import {
  newDetail,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { serializeNativeTree } from '../../packages/legacy-import/src/native-export';
import { recordControlsFixture } from './r14-record-controls';
import { reportRule } from './report-pdf';

/** R14 control probes use the real report owners; all scenario behavior is definition content. */
export function recordReportControlsFixture(prefix: string, legacy = false, reportCaller = false) {
  const f = recordControlsFixture(prefix);
  const { table, form, document } = f;
  const s = table.id + '_';
  table.scripts.find((r) => r.event === 'BU' && r.phase === 'BR()')!.text += `
    ${s}UNKNOWN.setVisible(false);${s}LINK.setEnabled(false);${s}LOCKED.setWarning('保持された警告');`;
  table.scripts.find((r) => r.event === 'AR' && r.phase === 'BR()')!.text += `
    instance.setVariant('promptOld',{field:${s}SEARCH,old:${s}SEARCH.oldValue});`;
  const identity = `var old=instance.getVariant('promptOld');if(old && (old.field!==${s}SEARCH || old.old!==${s}SEARCH.oldValue))throw Error('prompt identity/oldValue lost');`;
  table.scripts.find((r) => r.event === 'BU' && r.phase === 'BR()')!.text += identity;
  table.scripts.find((r) => r.event === 'AU')!.text += identity;
  f.root.scripts[0]!.text += `var saved=instance.createTableOperator('Select','${table.id}');saved.addKeyValue('ID','A');saved.next();
    ['TITLE','SEARCH','PHONE','NOTE','YM','CODE'].forEach(function(id){instance.returnMap.put('SAVED_'+id,saved.getValueOf(id));});`;

  document.editorSystem = {
    format: 1,
    subDBs: [],
    printFonts: [
      {
        id: 'BODY',
        attributes: {
          ID: 'BODY',
          FontName: 'Body',
          PDFFontName: 'Helvetica',
          PDFEncoding: 'Cp1252',
        },
      },
    ],
  };
  const header = newTable(prefix + '_Print', 'Report header');
  header.fields = [{ ...newField('KEY', 'Key'), nullable: false }, newField('TITLE', 'Title')];
  header.keys = [{ type: 'PK', fields: ['KEY'] }];
  const lines = newTable(prefix + '_PrintLines', 'Report lines');
  lines.fields = [
    { ...newField('OWNER', 'Owner'), nullable: false },
    { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false },
    newField('TEXT', 'Detail'),
  ];
  lines.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  const report = newFunction(prefix + '_PDF', header, 'XF390');
  report.headerKeys = ['KEY'];
  report.phrases = [
    {
      id: 'body',
      attributes: {
        Block: 'PARAGRAPH',
        Value: `&DataSource(${header.id}.TITLE)`,
        FontID: 'BODY',
        FontSize: '12',
      },
    },
  ];
  const block = newDetail('rows', header, lines);
  block.headerFields = ['KEY'];
  block.keyFields = ['OWNER', 'SEQ'];
  block.attributes = { FontID: 'BODY', FontSize: '10' };
  block.columns = [{ source: lines.id + '.TEXT', caption: 'Detail', options: '', visible: true }];
  report.details = [block];

  // A report-owned XF200 child exercises a second record's tab/draft while the parent waits.
  const childTable = newTable(prefix + '_Child', 'Report child');
  childTable.fields = [
    { ...newField('KEY', 'Key'), nullable: false },
    newField('TEXT', 'Child text'),
  ];
  childTable.keys = [{ type: 'PK', fields: ['KEY'] }];
  const child = newFunction(prefix + '_ChildForm', childTable, 'XF200');
  child.name = 'R14 report child';
  child.tabs = [{ id: 'text', caption: 'Child tab', attributes: {} }];
  child.fields.find((field) => field.source.endsWith('.TEXT'))!.tab = 'text';
  header.scripts = [
    reportRule(
      'exchange',
      'AR',
      'AR()',
      `
    if(instance.parmMap.get('KEY')!=='A' || instance.parmMap.get('GROUP')!=='A' || !/^[12]$/.test(String(instance.parmMap.get('CODE'))))throw Error('ordered report PUT lost');
    var outcome=instance.parmMap.get('OUTCOME');
    var d=session.getInputDialog();var v=d.addField('Report value','ALPHA',0,'value');v.setValue(outcome);
    var result=d.request('R14 report exchange');
    if(result===-1){instance.returnMap.put('VALUE','cancel must not apply');instance.cancelWithMessage('');}
    else {
      if(outcome==='nested') {instance.parmMap.put('KEY','child');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${child.id}');}
      instance.returnMap.put('VALUE','returned XF390');instance.returnMap.put('EMPTY','');instance.returnMap.put('NIL',null);instance.returnMap.put('CODE','2');
      instance.returnMap.put('KEY_REPLY',outcome==='key'?'B':'A');
      instance.returnMap.put('LOCK_REPLY',outcome==='locked'?'forged':null);
      instance.returnMap.put('DISABLED_REPLY',outcome==='disabled'?'https://forged.example/':null);
      instance.returnMap.put('RETURN_CODE',outcome==='99'?'99':outcome==='10'?'10':'00');
    }`,
    ),
  ];
  form.fields.find((field) =>
    field.source.endsWith('.SEARCH'),
  )!.options = `PROMPT_CALL(${report.id}),PROMPT_CALL_TO_PUT(${table.id}.GROUP;${table.id}.CODE;${table.id}.SEARCH;${table.id}.ID),PROMPT_CALL_TO_PUT_TO(GROUP;CODE;OUTCOME;KEY),PROMPT_CALL_TO_GET(VALUE;EMPTY;NIL;CODE;KEY_REPLY;LOCK_REPLY;DISABLED_REPLY),PROMPT_CALL_TO_GET_TO(${table.id}.SEARCH;${table.id}.PHONE;${table.id}.NOTE;${table.id}.CODE;${table.id}.ID;${table.id}.LOCKED;${table.id}.LINK)`;

  const seed = newFunction(prefix + '_Seed', table, 'XF200');
  const headerSeed = newFunction(prefix + '_HeaderSeed', header, 'XF200');
  const lineSeed = newFunction(prefix + '_LineSeed', lines, 'XF200');
  const childSeed = newFunction(prefix + '_ChildSeed', childTable, 'XF200');
  document.tables.push(header, lines, childTable);
  document.functions.push(report, seed, headerSeed, lineSeed, child, childSeed);

  // Reverse direction: an independent real XF390 calls the existing XF000 -> XF200 chain.
  const callerTable = newTable(prefix + '_Caller', 'Caller report');
  callerTable.fields = structuredClone(header.fields);
  callerTable.keys = structuredClone(header.keys);
  const caller = structuredClone(report);
  caller.id = prefix + '_CallerPDF';
  caller.table = callerTable.id;
  caller.phrases![0]!.attributes.Value = `&DataSource(${callerTable.id}.TITLE)`;
  callerTable.scripts = [
    reportRule(
      'record',
      'AR',
      'AR()',
      `
    var h=${callerTable.id}_TITLE;h.marker=73;instance.setVariant('header',h);
    instance.callFunction('${f.root.id}');
    if(h!==instance.getVariant('header') || h.marker!==73 || h.oldValue!=='Caller report bytes')throw Error('caller report replayed');
    instance.returnMap.put('RETURN_CODE','00');`,
    ),
  ];
  const callerSeed = newFunction(prefix + '_CallerSeed', callerTable, 'XF200');
  const entry = newFunction(prefix + '_ReportEntry', callerTable, 'XF000');
  entry.scripts = [
    reportRule(
      'start',
      'execute',
      '',
      `instance.parmMap.put('KEY','one');instance.callFunction('${caller.id}');`,
    ),
  ];
  document.tables.push(callerTable);
  document.functions.push(caller, callerSeed);
  if (reportCaller) document.functions.unshift(entry);
  else document.functions.push(entry);
  document.menus = [{ id: 'main', name: 'Main', functions: [reportCaller ? entry.id : f.root.id] }];

  let definition: ApplicationDefinition = f.definition;
  if (legacy) {
    const imported = importLegacyFiles({
      name: prefix,
      files: [
        {
          name: 'modern.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    const tree = imported.sources[0]!.tree;
    for (const fn of tree.children.filter(
      (node) => node.name === 'Function' && node.attributes.Type === 'XF390',
    )) {
      const detail = fn.children.find((node) => node.name === 'Detail')!;
      fn.attributes = {
        ...fn.attributes,
        DetailTable: detail.attributes.Table!,
        HeaderKeyFields: detail.attributes.HeaderKeyFields!,
        KeyFields: '',
        TableFontID: 'BODY',
        TableFontSize: '10',
        FutureLegacy: 'R14 retained',
      };
      fn.children = [...fn.children.filter((node) => node.name !== 'Detail'), ...detail.children];
      delete fn.content;
    }
    const native = importLegacyFiles({
      name: prefix,
      files: [
        { name: 'legacy.xeaf', base64: Buffer.from(serializeNativeTree(tree)).toString('base64') },
      ],
    });
    definition = applicationFromLegacy(
      native.bundle,
      Object.fromEntries(native.sources.map((source) => [source.document.id, source.tree])),
    );
  }
  const persistedForm = definition.documents[0]!.functions.find((fn) => fn.id === form.id)!;
  const persistedChild = definition.documents[0]!.functions.find((fn) => fn.id === child.id)!;
  return {
    ...f,
    definition,
    document: definition.documents[0]!,
    report,
    header,
    lines,
    child,
    childTable,
    seed,
    headerSeed,
    lineSeed,
    childSeed,
    callerSeed,
    entry,
    extraTab: persistedForm.tabs!.find((tab) => tab.caption === '連絡先')!.id,
    childTab: persistedChild.tabs![0]!.id,
    startId: reportCaller ? entry.id : f.root.id,
  };
}

export function recordReportControlSeeds(
  f: ReturnType<typeof recordReportControlsFixture>,
): [string, Record<string, string>][] {
  return [
    [f.catalogEdit.id, { GROUP: 'A', CODE: '1', LABEL: 'First' }],
    [f.catalogEdit.id, { GROUP: 'A', CODE: '2', LABEL: 'Second' }],
    [
      f.seed.id,
      {
        ID: 'A',
        TITLE: 'before',
        STATE: 'new',
        GROUP: 'A',
        CODE: '1',
        SEARCH: 'initial',
        PHONE: '0312345678',
        NOTE: 'initial note',
        UNKNOWN: 'hidden retained',
      },
    ],
    [f.headerSeed.id, { KEY: 'A', TITLE: 'R14 report bytes' }],
    [f.lineSeed.id, { OWNER: 'A', SEQ: '1', TEXT: 'R14 detail bytes' }],
    [f.childSeed.id, { KEY: 'child', TEXT: 'child before' }],
    [f.callerSeed.id, { KEY: 'one', TITLE: 'Caller report bytes' }],
  ];
}
