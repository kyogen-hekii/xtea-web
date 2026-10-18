import { newField, newFunction, newTable } from '@xtea/model';
import { reportFixture, reportRule } from './report-pdf';

export type ReportReferenceCase = 'found' | 'missing' | 'nullable';
export const reportEventPhases = ['BR()', 'BR(zed)', 'AR(zed)', 'BR(alpha)', 'AR(alpha)', 'AR()'];
export function reportEventsFixture(
  prefix = 'ReportEvents',
  reference: ReportReferenceCase = 'found',
  waits = false,
) {
  const f = reportFixture(prefix);
  const primary = f.table.id;
  f.table.fields.push(newField('NEXT', 'Second reference'));
  f.edit.fields.push({
    source: primary + '.NEXT',
    caption: 'Second reference',
    options: '',
    visible: true,
  });
  f.lookup.fields.push({ ...newField('VIRTUAL', 'Virtual'), virtual: true });
  const first = f.table.references[0]!;
  first.alias = 'zed';
  first.displayFields.push('VIRTUAL');
  f.table.references.push({
    ...structuredClone(first),
    id: 'second',
    alias: 'alpha',
    fields: [primary + '.NEXT'],
  });
  f.report.phrases![1]!.attributes.Value = `&DataSource(${primary}.TITLE)&Text( / )&DataSource(zed.LABEL)&Text( / )&DataSource(alpha.LABEL)&Text( / )&DataSource(${primary}.COMPUTED)`;
  const log = (label: string) =>
    `instance.setVariant('log',(instance.getVariant('log')||'')+'${label}|');`;
  const wait = (title: string) =>
    `var option=session.getOptionDialog();option.addOption('Continue');option.request('${title}');`;
  const bound = `if(instance.getFieldObjectByID('${primary}','KEY')!==${primary}_KEY || instance.getFieldObjectByID('zed','LABEL')!==zed_LABEL || instance.getFieldObjectByID('alpha','LABEL')!==alpha_LABEL) throw Error('report target binding');`;
  const stable = `if(instance.getVariant('primary')!==${primary}_KEY || instance.getVariant('first')!==zed_LABEL || instance.getVariant('second')!==alpha_LABEL) throw Error('report target replaced');`;
  const child = newFunction(prefix + '_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [reportRule('child', 'execute', '', wait('Report child wait'))];
  f.document.functions.push(child);
  f.root.scripts[0]!.text = `
    var insert=instance.createTableOperator('Insert','${f.lookup.id}');
    insert.setValueOf('CODE','P');insert.setValueOf('LABEL','First party');insert.execute();
    var second=instance.createTableOperator('Insert','${f.lookup.id}');
    second.setValueOf('CODE','Q');second.setValueOf('LABEL','Second party');second.execute();
    var row=instance.createTableOperator('Insert','${primary}');
    row.setValueOf('KEY','one');row.setValueOf('TITLE','Report row');row.setValueOf('LOOKUP','P');
    row.setValueOf('NEXT',${reference === 'nullable' ? 'null' : reference === 'missing' ? "'absent'" : "'Q'"});row.execute();
    instance.parmMap.put('KEY','before-BR');instance.callFunction('${f.report.id}');
  `;
  f.table.scripts = [
    reportRule(
      'table-BR',
      'BR',
      'native-wildcard',
      bound +
        log('tBR') +
        `
      if(${primary}_KEY.value!=='before-BR') throw Error('BR did not bind parameters');
      instance.setVariant('primary',${primary}_KEY);instance.setVariant('first',zed_LABEL);instance.setVariant('second',alpha_LABEL);
      ${primary}_KEY.value='one';${primary}_COMPUTED.value='calculated';
      ${waits ? wait('Report BR wait') : ''}
    `,
    ),
  ];
  f.report.scripts = [reportRule('function-BR', 'BR', '', bound + stable + log('fBR'))];
  for (const phase of reportEventPhases) {
    let text = bound + stable + log('t' + phase);
    if (phase === 'BR()')
      text += `if(${primary}_TITLE.value!=='Report row' || ${primary}_COMPUTED.value!=='calculated') throw Error('primary read binding');`;
    if (phase === 'BR(zed)')
      text += `zed_LABEL.value='discard first';zed_VIRTUAL.value='discard virtual';${waits ? wait('Report reference wait') : ''}`;
    if (phase === 'AR(zed)')
      text += `if(zed_LABEL.value!=='First party' || !zed_VIRTUAL.isNull()) throw Error('reference clear/load ordering');`;
    if (phase === 'BR(alpha)')
      text +=
        `if(zed_LABEL.value!=='First party') throw Error('reference definition order');alpha_LABEL.value='discard second';alpha_VIRTUAL.value='discard virtual';` +
        (waits
          ? `session.executeFunction('${child.id}',null);${bound}${stable}${log('child-return')}`
          : '');
    if (phase === 'AR(alpha)')
      text +=
        reference === 'found'
          ? "if(alpha_LABEL.value!=='Second party' || !alpha_VIRTUAL.isNull()) throw Error('second reference binding');"
          : "throw Error('missing reference dispatched AR(alias)');";
    if (phase === 'AR()')
      text +=
        (reference === 'found'
          ? "if(alpha_LABEL.value!=='Second party') throw Error('terminal found reference');"
          : "if(!alpha_LABEL.isNull() || !alpha_VIRTUAL.isNull()) throw Error('reference not cleared after BR(alias)');") +
        (waits ? wait('Report terminal wait') : '');
    f.table.scripts.push(reportRule('table-' + phase, 'AR', phase, text));
    f.report.scripts.push(
      reportRule(
        'function-' + phase,
        'AR',
        phase,
        bound +
          stable +
          log('f' + phase) +
          (phase === 'AR()' ? "instance.returnMap.put('EVENTS',instance.getVariant('log'));" : ''),
      ),
    );
  }
  for (const [index, phase] of ['AS()', '', 'BR(unknown)'].entries()) {
    const held = reportRule('held-' + index, 'AR', phase, "throw Error('held report rule');");
    held.attributes.Hold = 'T';
    (index % 2 ? f.report : f.table).scripts.push(held);
  }
  const expected =
    [
      'tBR',
      'fBR',
      ...reportEventPhases.flatMap((phase) =>
        phase === 'AR(alpha)' && reference !== 'found'
          ? []
          : ['t' + phase, ...(waits && phase === 'BR(alpha)' ? ['child-return'] : []), 'f' + phase],
      ),
    ].join('|') + '|';
  return { ...f, child, expected };
}

/** Both zero and nonzero targets exist: a sentinel skip must not be mistaken for a SQL miss. */
export function numericReportEventsFixture(key: '0' | '7', nullable = true, waits = false) {
  const skip = nullable && key === '0';
  const f = reportEventsFixture('NumericEvents', skip ? 'nullable' : 'found', waits);
  const numbers = newTable('NumericTargets', 'Numeric targets');
  numbers.fields = [
    { ...newField('CODE', 'Code'), type: 'INTEGER', nullable: false },
    newField('LABEL', 'Label'),
    { ...newField('VIRTUAL', 'Virtual'), virtual: true },
  ];
  numbers.keys = [{ type: 'PK', fields: ['CODE'] }];
  f.document.tables.push(numbers);
  f.table.fields.find((field) => field.id === 'NEXT')!.type = 'INTEGER';
  f.table.fields.find((field) => field.id === 'NEXT')!.nullable = nullable;
  f.table.references[1]!.target = numbers.id;
  const seed = `for(var code of [0,7]) {var target=instance.createTableOperator('Insert','${numbers.id}');target.setValueOf('CODE',code);target.setValueOf('LABEL','Second party');target.execute();}`;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    /row\.setValueOf\('NEXT',(?:null|'Q')\)/,
    `row.setValueOf('NEXT',${key})`,
  ).replace("instance.parmMap.put('KEY'", seed + "instance.parmMap.put('KEY'");
  const after = f.table.scripts.find((script) => script.phase === 'AR(alpha)')!;
  // Record an observable AR effect instead of throwing: the test must catch even a successful wrong dispatch.
  after.text = `instance.setVariant('log',instance.getVariant('log')+'tAR(alpha)|');var effect=instance.createTableOperator('Insert','${numbers.id}');effect.setValueOf('CODE',9);effect.setValueOf('LABEL','AR effect');effect.execute();`;
  const terminal = f.table.scripts.find((script) => script.phase === 'AR()')!;
  terminal.text =
    terminal.text.replace(
      "if(!alpha_LABEL.isNull() || !alpha_VIRTUAL.isNull()) throw Error('reference not cleared after BR(alias)');",
      '',
    ) + "instance.returnMap.put('ALIAS',alpha_LABEL.value);";
  return { ...f, numbers, skip };
}

/** BR(alias) empties an originally nonempty VARCHAR key; an actual empty-key target distinguishes skip from miss. */
export function emptyReportEventsFixture(nullable: boolean, waits = false) {
  const f = reportEventsFixture('EmptyEvents', nullable ? 'nullable' : 'found', waits);
  f.table.fields.find((field) => field.id === 'NEXT')!.nullable = nullable;
  const seed = `var empty=instance.createTableOperator('Insert','${f.lookup.id}');empty.setValueOf('CODE','');empty.setValueOf('LABEL','Empty key party');empty.execute();`;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "row.setValueOf('NEXT',null)",
    "row.setValueOf('NEXT','Q')",
  ).replace("instance.parmMap.put('KEY'", seed + "instance.parmMap.put('KEY'");
  f.table.scripts.find((script) => script.phase === 'BR(alpha)')!.text +=
    `if(${f.table.id}_NEXT.value!=='Q') throw Error('reference key before BR edit');${f.table.id}_NEXT.value='';`;
  const after = f.table.scripts.find((script) => script.phase === 'AR(alpha)')!;
  // Keep the hit binding/clear assertions, and make every dispatched AR observable in SQL/audit too.
  after.text = after.text.replace("throw Error('missing reference dispatched AR(alias)');", '');
  after.text += `var effect=instance.createTableOperator('Insert','${f.lookup.id}');effect.setValueOf('CODE','empty-AR-effect');effect.setValueOf('LABEL','AR effect');effect.execute();`;
  const terminal = f.table.scripts.find((script) => script.phase === 'AR()')!;
  terminal.text =
    terminal.text.replace(
      "if(alpha_LABEL.value!=='Second party') throw Error('terminal found reference');",
      '',
    ) +
    `instance.returnMap.put('ALIAS',alpha_LABEL.value);instance.returnMap.put('ALIAS_VIRTUAL',alpha_VIRTUAL.value);instance.returnMap.put('REFERENCE_KEY',${f.table.id}_NEXT.value);`;
  for (const script of [...f.table.scripts, ...f.report.scripts])
    script.text = script.text.replaceAll('Second party', 'Empty key party');
  return { ...f, skip: nullable };
}
