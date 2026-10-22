import { newField, newFunction, newTable, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportFixture } from './header-detail-report';
import { legacyHeaderDetailXml } from './header-detail-report-legacy';
import { reportRule } from './report-pdf';
import { serializeNativeTree } from '../../packages/legacy-import/src/native-export';

export type ReferenceReportForm = 'web' | 'modern' | 'legacy';

/** E08: the same edited composite graph feeds header and independent detail scopes.
 * Only alpha.LABEL is output: zed has no explicit Fields and is a hidden prerequisite. */
export function headerDetailReferenceEditorFixture(
  form: ReferenceReportForm = 'web',
  draft = false,
) {
  const f = headerDetailReportFixture('Reference' + form, false, 2);
  const destination = newTable('Delivery', 'Delivery');
  destination.fields = ['NO', 'AREA', 'LABEL', 'STATE'].map((id) => newField(id, id));
  destination.keys = [{ type: 'PK', fields: ['NO', 'AREA'] }];
  f.lookup.fields.push(...['AREA', 'NEXT', 'ZONE'].map((id) => newField(id, id)));
  f.lookup.keys = [{ type: 'PK', fields: ['AREA', 'CODE'] }];
  f.document.tables.push(destination);
  f.report.attributes.PageSize = 'A4';
  f.report.phrases![1]!.attributes.Value = '&Text(Header:)&DataSource(alpha.LABEL)';
  f.report.phrases!.at(-1)!.attributes.Value = '&Text(END)';
  f.first.columns = [
    {
      source: f.lines.id + '.TEXT',
      caption: 'Row',
      visible: true,
      options: '',
      attributes: { Width: '40' },
    },
    {
      source: 'alpha.LABEL',
      caption: 'Destination',
      visible: true,
      options: '',
      attributes: { Width: '60' },
    },
  ];
  // Ordering by a reference value is evaluated after reads; rows are not replayed.
  f.first.attributes.OrderBy = 'alpha.LABEL(A);' + f.lines.id + '.SEQ(D)';
  f.second.columns.push({
    source: 'alpha.LABEL',
    caption: 'Note destination',
    visible: true,
    options: '',
    attributes: { Width: '30' },
  });
  const owners = [f.table, f.lines, f.notes];
  for (const [index, table] of owners.entries()) {
    table.fields.push(newField('SCOPE', 'Lookup region'));
    if (index === 2) table.fields.push(newField('LOOKUP', 'Lookup token'));
    table.scripts = [];
    table.references = [
      {
        id: 'prerequisite-' + index,
        target: f.lookup.id,
        alias: 'zed',
        fields: [table.id + '.LOOKUP', table.id + '.SCOPE'],
        // Browser imports begin with a real reversed mapping to correct in the editor.
        targetFields: draft ? ['AREA', 'CODE'] : ['CODE', 'AREA'],
        displayFields: [],
        enforce: false,
        attributes: { Order: '100', Optional: 'T', Future: 'keep-' + index },
      },
      {
        id: 'output-' + index,
        target: destination.id,
        alias: 'alpha',
        fields: ['zed.NEXT', 'zed.ZONE'],
        targetFields: [],
        displayFields: ['LABEL'],
        enforce: false,
        attributes: { Order: '20', Optional: 'T', FixedWhere: "STATE = 'active'" },
      },
      {
        id: 'dormant-' + index,
        target: destination.id,
        alias: 'unused',
        fields: [table.id + '.LOOKUP', table.id + '.SCOPE'],
        targetFields: ['NO', 'AREA'],
        displayFields: ['LABEL'],
        enforce: false,
        attributes: { Order: '30', Optional: 'T' },
      },
    ];
    const label = ['H', 'L', 'N'][index]!;
    const rowKey = index === 1 ? 'SEQ' : 'N';
    const owner = [f.report, f.first, f.second][index]!;
    owner.scripts = [];
    for (const phase of ['BR', 'BR()', 'BR(zed)', 'AR(zed)', 'BR(alpha)', 'AR(alpha)', 'AR()']) {
      let body = index === 0 && phase === 'BR' ? "instance.setVariant('trace',[]);" : '';
      body += `instance.getVariant('trace').push('${label}'+${index === 0 ? "''" : table.id + '_' + rowKey + '.value'}+':${phase}');`;
      if (phase === 'BR' && index !== 0)
        body += `if(alpha_LABEL.value!=='')throw Error('detail not initialized');`;
      if (phase === 'BR(zed)')
        body += `if(instance.parmMap.get('REPAIR')==='T')${table.id}_LOOKUP.value='P';`;
      if (phase === 'BR(alpha)') body += "alpha_LABEL.value='Prepared';";
      if (phase === 'AR()')
        body += "instance.returnMap.put('EVENTS',instance.getVariant('trace').join('|'));";
      table.scripts.push(
        reportRule(label + phase, phase === 'BR' ? 'BR' : 'AR', phase === 'BR' ? '' : phase, body),
      );
    }
    table.scripts.push(
      reportRule('inactive', 'AR', 'BR(unused)', "throw Error('dormant reference executed');"),
    );
  }
  const seed = newFunction('Seed', f.table, 'XF000');
  seed.table = '';
  const insert = (table: string, values: Record<string, string | number | null>) =>
    `var op=instance.createTableOperator('Insert','${table}');` +
    Object.entries(values)
      .map(([key, value]) => `op.setValueOf('${key}',${JSON.stringify(value)});`)
      .join('') +
    'op.execute();';
  let seedText = insert(f.lookup.id, { AREA: 'north', CODE: 'P', NEXT: '9', ZONE: 'west' });
  seedText += insert(f.lookup.id, { AREA: 'south', CODE: 'P', NEXT: 'wrong', ZONE: 'west' });
  seedText += insert(destination.id, { NO: '9', AREA: 'west', LABEL: 'arrived', STATE: 'active' });
  for (const [key, lookup] of [
    ['one', 'P'],
    ['missing', 'X'],
    ['nullable', ''],
    ['sqlnull', null],
    ['repair', 'stale'],
  ] as const) {
    seedText += insert(f.table.id, { KEY: key, TITLE: key, LOOKUP: lookup, SCOPE: 'north' });
    for (const seq of [1, 2])
      seedText += insert(f.lines.id, {
        OWNER: key,
        SEQ: seq,
        TEXT: key + '-line-' + seq,
        LOOKUP: lookup,
        SCOPE: 'north',
        ACTIVE: 1,
      });
    seedText += insert(f.notes.id, {
      PARENT: key,
      N: 1,
      MEMO: key + '-note',
      LOOKUP: lookup,
      SCOPE: 'north',
    });
  }
  seedText += insert(f.table.id, {
    KEY: 'empty',
    TITLE: 'Empty blocks',
    LOOKUP: 'P',
    SCOPE: 'north',
  });
  seed.scripts = [reportRule('seed', 'execute', '', seedText + 'instance.commit();')];
  f.root.scripts = [
    reportRule(
      'run',
      'execute',
      '',
      `instance.parmMap.put('KEY',instance.parmMap.get('ROW')||'one');instance.callFunction('${f.report.id}');`,
    ),
  ];
  // Only these owners run in this focused fixture; omit obsolete party columns/functions.
  f.document.functions = [f.root, seed, f.report];
  let definition: ApplicationDefinition = f.definition;
  if (form !== 'web') {
    const xml =
      form === 'legacy' ? legacyHeaderDetailXml(f.document) : exportRuntimeFunctionsXml(f.document);
    const parsed = importLegacyFiles({
      name: form,
      files: [{ name: form + '.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const tree = parsed.sources[0]!.tree;
    for (const table of tree.children.filter((node) => node.name === 'Table'))
      for (const ref of table.children.filter(
        (node) => node.name === 'Refer' && node.attributes.Future,
      )) {
        ref.children.push({
          id: ref.id + '-future',
          path: ref.path + '/FutureReference[1]',
          name: 'FutureReference',
          text: '',
          attributes: { Policy: 'opaque' },
          children: [],
        });
        delete ref.content;
      }
    const { bundle, sources } = importLegacyFiles({
      name: form,
      files: [
        { name: form + '.xeaf', base64: Buffer.from(serializeNativeTree(tree)).toString('base64') },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
    definition.documents[0]!.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
  }
  return { ...f, destination, seed, definition, owners };
}

export function referenceReportTrace(found: boolean, legacy = false) {
  const groups: [string, string[]][] = [
    ['H', ['']],
    ['L', ['1', '2']],
    ...(!legacy ? [['N', ['1']] as [string, string[]]] : []),
  ];
  return groups
    .flatMap(([label, rows]) =>
      rows.flatMap((row) =>
        [
          'BR',
          'BR()',
          'BR(zed)',
          ...(found ? ['AR(zed)'] : []),
          'BR(alpha)',
          ...(found ? ['AR(alpha)'] : []),
          'AR()',
        ].map((phase) => `${label}${phase === 'BR' && label !== 'H' ? '0' : row}:${phase}`),
      ),
    )
    .join('|');
}
