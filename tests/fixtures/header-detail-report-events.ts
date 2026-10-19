import { newField, newFunction } from '@xtea/model';
import { headerDetailReportFixture } from './header-detail-report';
import { reportRule } from './report-pdf';

export type HeaderReportReference = 'found' | 'missing' | 'nullable';
export const headerReportPhases = [
  'BR',
  'BR()',
  'BR(zed)',
  'AR(zed)',
  'BR(alpha)',
  'AR(alpha)',
  'AR()',
];

/** Definition-only S02 acceptance: deliberately nonalphabetic references, unrelated blocks. */
export function headerDetailReportEventsFixture(
  prefix = 'EventOutput',
  reference: HeaderReportReference = 'found',
  waits = false,
  count = 2,
) {
  const f = headerDetailReportFixture(prefix, false, count);
  const key = reference === 'found' ? 'Q' : reference === 'missing' ? 'absent' : '';
  const wait = (title: string) =>
    `var dialog=session.getOptionDialog();dialog.addOption('Continue');dialog.request('${title}');`;
  const child = newFunction(prefix + '_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [reportRule('child', 'execute', '', wait('Detail child wait'))];
  f.document.functions.push(child);
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "row.setValueOf('LOOKUP','P')",
    "row.setValueOf('LOOKUP','P');row.setValueOf('NEXT','before')",
  )
    .replace(
      "line.setValueOf('LOOKUP','P')",
      "line.setValueOf('LOOKUP','P');line.setValueOf('NEXT','before')",
    )
    .replace(
      "note.setValueOf('MEMO','Selected note')",
      "note.setValueOf('MEMO','Selected note');note.setValueOf('LOOKUP','P');note.setValueOf('NEXT','before')",
    )
    .replace("instance.parmMap.put('KEY','one')", "instance.parmMap.put('KEY','before')")
    .replace(
      'insert.execute();',
      `insert.execute();for(var code of ['Q','']){var target=instance.createTableOperator('Insert','${f.lookup.id}');target.setValueOf('CODE',code);target.setValueOf('LABEL',code==='Q'?'Second party':'Blank party');target.execute();}`,
    );
  f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE)&Text( / )&DataSource(zed.LABEL)&Text( / )&DataSource(alpha.LABEL)`;
  f.report.phrases!.at(-1)!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
  f.first.columns[1]!.source = 'zed.LABEL';
  f.first.attributes.OrderBy = f.lines.id + '.SEQ(A)';
  const expected: string[] = [];
  const headerAlpha = reference === 'found' ? 'Second party' : 'Prepared';
  const detailAlpha =
    reference === 'found' ? 'Second party' : reference === 'nullable' ? 'Blank party' : 'Prepared';

  for (const [table, owner, label, rowField, textField] of [
    [f.table, f.report, 'H', 'KEY', 'TITLE'],
    [f.lines, f.first, 'L', 'SEQ', 'TEXT'],
    [f.notes, f.second, 'N', 'N', 'MEMO'],
  ] as const) {
    const header = label === 'H';
    table.fields.push(newField('NEXT', 'Second reference'));
    if (label === 'N') table.fields.push(newField('LOOKUP', 'First reference'));
    const first = structuredClone(f.table.references[0]!);
    first.id = 'first';
    first.alias = 'zed';
    first.fields = [table.id + '.LOOKUP'];
    table.references = [
      first,
      { ...structuredClone(first), id: 'second', alias: 'alpha', fields: [table.id + '.NEXT'] },
      { ...structuredClone(first), id: 'inactive', alias: 'unused' },
    ];
    const binding = `if(instance.getFieldObjectByID('${table.id}','${rowField}')!==${table.id}_${rowField} || instance.getFieldObjectByID('zed','LABEL')!==zed_LABEL || instance.getFieldObjectByID('alpha','LABEL')!==alpha_LABEL)throw Error('target binding ${label}');`;
    const stable =
      `if(heldPrimary!==${table.id}_${rowField} || heldAlias!==zed_LABEL)throw Error('replaced columns ${label}');` +
      (header
        ? ''
        : `if(instance.getFieldObjectByID('${f.table.id}','KEY')!==instance.getVariant('headerKey') || zed_LABEL===instance.getVariant('headerAlias'))throw Error('header/detail scope ${label}');`);
    const log = (role: string, phase: string) =>
      `instance.getVariant('trace').push('${label}'+${header ? "''" : table.id + '_' + rowField + '.value'}+'.${role}.${phase}');`;
    table.scripts = [];
    owner.scripts = [];
    for (const phase of headerReportPhases) {
      let body = binding;
      if (phase === 'BR') {
        body += header
          ? `instance.setVariant('trace',[]);if(${table.id}_KEY.value!=='before')throw Error('caller BR binding');${table.id}_KEY.value='one';instance.setVariant('headerKey',${table.id}_KEY);instance.setVariant('headerAlias',zed_LABEL);`
          : `if(${table.id}_${rowField}.value!==0 || zed_LABEL.value!=='' || alpha_LABEL.value!=='')throw Error('row BR initialization');`;
        body += `var heldPrimary=typeof heldPrimary==='undefined'?${table.id}_${rowField}:heldPrimary;var heldAlias=typeof heldAlias==='undefined'?zed_LABEL:heldAlias;`;
      }
      body += stable + log('t', phase);
      if (phase === 'BR' && header && waits) body += wait('Header BR wait');
      if (phase === 'BR(zed)') {
        body += "zed_LABEL.value='First prepared';";
        if (!header && waits)
          body += `if(${table.id}_${rowField}.value===1){session.executeFunction('${child.id}',null);${binding}${stable}}`;
      }
      if (phase === 'AR(zed)')
        body += "if(zed_LABEL.value!=='Reference party')throw Error('first reference read');";
      if (phase === 'BR(alpha)') {
        body += `if(zed_LABEL.value!=='Reference party' || ${table.id}_NEXT.value!=='before')throw Error('ordered reference binding');${table.id}_NEXT.value='${key}';alpha_LABEL.value='Prepared';`;
        if (header && waits) body += wait('Header reference wait');
      }
      if (phase === 'AR(alpha)')
        body += `if(alpha_LABEL.value!=='${header ? headerAlpha : detailAlpha}')throw Error('second reference read');`;
      if (phase === 'AR()')
        body += `${table.id}_${textField}.value='${label}'+${header ? "''" : table.id + '_' + rowField + '.value'}+' / '+zed_LABEL.value+' / '+alpha_LABEL.value;`;
      table.scripts.push(
        reportRule(
          label + '-table-' + phase,
          phase === 'BR' ? 'BR' : 'AR',
          phase === 'BR' ? 'wildcard' : phase,
          body,
        ),
      );
      owner.scripts.push(
        reportRule(
          label + '-owner-' + phase,
          phase === 'BR' ? 'BR' : 'AR',
          phase === 'BR' ? '' : phase,
          binding +
            stable +
            log('o', phase) +
            (phase === 'AR()'
              ? (label === 'N' && waits ? wait('Detail terminal wait') : '') +
                "instance.returnMap.put('EVENTS',instance.getVariant('trace').join('|'));"
              : ''),
        ),
      );
    }
    for (const phase of ['BR(unused)', 'AR(unused)'])
      for (const target of [table, owner])
        target.scripts.push(
          reportRule(
            label + '-inactive-' + phase,
            'AR',
            phase,
            "throw Error('inactive reference executed');",
          ),
        );
    for (const [index, phase] of ['AS()', '', 'BR(unknown)'].entries()) {
      const held = reportRule(
        label + '-held-' + index,
        'AR',
        phase,
        "unused_LABEL.value='held dependency';throw Error('held rule executed');",
      );
      held.attributes.Hold = 'T';
      (index % 2 ? owner : table).scripts.push(held);
    }
    const rows = header
      ? ['']
      : label === 'L'
        ? Array.from({ length: count }, (_, i) => String(i + 1))
        : ['1'];
    for (const row of rows)
      for (const phase of headerReportPhases) {
        if (
          phase === 'AR(alpha)' &&
          (reference === 'missing' || (header && reference === 'nullable'))
        )
          continue;
        // Per-row BR runs before the source key is loaded.
        const boundRow = !header && phase === 'BR' ? '0' : row;
        expected.push(label + boundRow + '.t.' + phase, label + boundRow + '.o.' + phase);
      }
  }
  return { ...f, child, expected: expected.join('|'), headerAlpha, detailAlpha };
}
