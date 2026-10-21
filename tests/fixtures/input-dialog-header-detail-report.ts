import { newDetail, newField, newFunction, newTable } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { inputDialogReportFixture, inputReportPhases } from './input-dialog-report';
import { legacyHeaderDetailXml } from './header-detail-report-legacy';
import { reportRule } from './report-pdf';

export type InputHeaderDetailDesign = 'Web' | 'Modern' | 'Legacy';

/** Real XF390 bindings; the nested prompt content is also used by the XF290 regression. */
export function inputDialogHeaderDetailReportFixture(design: InputHeaderDetailDesign = 'Web') {
  const f = inputDialogReportFixture(design !== 'Web', false, false);
  const lines = newTable(design === 'Web' ? 'Input390Lines' : 'Archive390Entries', 'Entries');
  lines.fields = [
    newField('OWNER', 'Owner'),
    { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false },
    newField('TITLE', 'Description'),
    newField('LOOKUP', 'Lookup'),
  ];
  lines.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  const lookup = f.document.tables[1]!;
  lines.references = [
    {
      id: 'party',
      target: lookup.id,
      alias: 'party',
      fields: [lines.id + '.LOOKUP'],
      targetFields: ['CODE'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  f.report.type = 'XF390';
  f.report.headerKeys = Object.keys(f.key);
  delete f.report.attributes.KeyFields;
  const detail = newDetail('entries', f.table, lines);
  detail.headerFields = ['KEY'];
  detail.keyFields = ['OWNER', 'SEQ'];
  detail.name = 'First entries';
  detail.attributes = { FontID: 'BODY', FontSize: '10', OrderBy: lines.id + '.SEQ(A)' };
  detail.columns = [
    {
      source: lines.id + '.TITLE',
      caption: 'Description',
      visible: true,
      options: '',
      attributes: { Width: '70' },
    },
    {
      source: 'party.LABEL',
      caption: 'Party',
      visible: true,
      options: '',
      attributes: { Width: '50' },
    },
  ];
  f.report.details = [detail, { ...structuredClone(detail), id: 'again', name: 'Second entries' }];
  const note = (id: string, text: string) => `
    var op=instance.createTableOperator('Insert','${f.effects.id}');op.setValueOf('ID',${id});op.setValueOf('TEXT',${text});op.execute();
    session.setAttribute('Input390'+(${id}),${text});
  `;
  const rules = (tableId: string, header: boolean) =>
    inputReportPhases.map((phase, index) =>
      reportRule(
        'typed' + index,
        phase === 'BR' ? 'BR' : 'AR',
        phase === 'BR' ? '' : phase,
        `
    ${
      header
        ? `
      if(${index}===0){var binding='Header';var row=1;var heldCell=${tableId}_TITLE;var heldAlias=party_LABEL;var privateHeader=42;instance.setVariant('headerCell',heldCell);instance.setVariant('nextBlock',0);}
      if(privateHeader!==42)throw Error('header binding lost');
    `
        : `
      if(${index}===0){
        if(typeof privateHeader!=='undefined')throw Error('header variables leaked');
        var row=typeof row==='undefined'?0:row;row++;
        if(row===1){var block=instance.getVariant('nextBlock')+1;instance.setVariant('nextBlock',block);var binding='Block'+block;var heldCell=${tableId}_TITLE;var heldAlias=party_LABEL;var closure=function(){return heldCell;};
          if(block>1 && instance.getVariant('priorBlockCell')===heldCell)throw Error('blocks share cell');
          instance.setVariant('priorBlockCell',heldCell);
        }
        if(closure()!==heldCell || row>2 || heldCell===instance.getVariant('headerCell'))throw Error('block state lost');
      }
    `
    }
    if(heldCell!==${tableId}_TITLE || heldAlias!==party_LABEL || instance.getFieldObjectByID('${tableId}','TITLE')!==heldCell)throw Error('binding identity lost');
    var stage=binding+' row '+row+' ${phase}';var effect=${header ? '5000' : 'block*1000'}+row*100+${index}*2;
    ${note('effect', 'stage')}
    var old=heldCell.oldValue;var token={stage:stage,cell:heldCell,alias:heldAlias};
    var d=session.getInputDialog();var list=d.getFieldList();
    var code=d.addField('Report code','ALPHA',0,'code');code.setSize(40);code.setValue('draft');code.setComment('Retained '+stage);
    var amount=d.addField('Report amount','NUMERIC',0,'amount');amount.setSize(8);amount.setDecimal(2);amount.setValue(2.25);
    var date=d.addField('Report date','DATE',1,'date');date.setValue('20240229');
    var choice=d.addField('Report choice','LISTBOX',1,'choice');var item={tag:'original'};choice.addItem('Original',item);choice.addItem('False',false);
    var flag=d.addField('Report flag','CHECKBOX',1,'flag');flag.setValue(false);
    var empty=d.addField('Report empty','ALPHA',1,'empty');empty.setValue('');
    var locked=d.addField('Report locked','ALPHA',-1,'locked');locked.setEditable(false);locked.setValue('trusted');
    var disabled=d.addField('Report disabled','ALPHA',1);disabled.setEditable(false);disabled.setValue('fixed');
    var padded=d.addField('Report padded','ZEROFILL',1,'padded');padded.setSize(4);padded.setValue('12');
    var kanji=d.addField('Report kanji','KANJI',1,'kanji');kanji.setSize(4);kanji.setValue('日本語');
    var text=d.addField('Report text','TEXTAREA',1,'text');text.setSize(40);text.setValue('line 1\\nline 2');
    code.setPrompter('ReportInputPrompt','code;amount;flag;empty;date;choice','CODE;AMOUNT;FLAG;EMPTY;DATE;CHOICE','CODE;AMOUNT;FLAG;EMPTY;LOCKED;CHOICE','code;amount;flag;empty;locked;choice');
    d.setWidth(700);d.setMessageHeight(75);d.setMessage(stage);
    var status=d.request(stage);
    if(token.stage!==stage || token.cell!==heldCell || token.alias!==heldAlias || heldCell!==${tableId}_TITLE || heldAlias!==party_LABEL || heldCell.oldValue!==old || list.get(0)!==code || (choice.getValue()!==item && choice.getValue()!==false) || choice.getItem()!==(choice.getValue()===false?'False':'Original') || choice.getItemCount()!==2 || d.getValueOfFieldByParmID('code')!==code.getValue() || code.getParmID()!=='code' || disabled.isEditable())throw Error('typed dialog/binding replay');
    if(status!==0)throw Error('Input390 declined '+stage);
    if(code.getValue()==='reject')throw Error('Input390 rejected '+stage);
    instance.returnMap.put(stage,{code:code.getValue(),amount:amount.getValue(),date:date.getValue(),flag:flag.getValue(),empty:empty.getValue(),locked:locked.getValue(),padded:padded.getValue(),kanji:kanji.getValue(),text:text.getValue(),choice:choice.getValue(),choiceText:choice.getItem()});
    ${note('effect+1', "'after '+stage")}
  `,
      ),
    );
  f.table.scripts = rules(f.table.id, true);
  lines.scripts = rules(lines.id, false);
  f.document.tables.push(lines);
  const lineEdit = newFunction(lines.id + 'Edit', lines, 'XF200');
  f.document.functions.push(lineEdit);
  const parameters = Object.entries(f.key)
    .map(([key, value]) => `instance.parmMap.put(${JSON.stringify(key)},${JSON.stringify(value)});`)
    .join('');
  f.root.scripts = [
    reportRule(
      'owner',
      'execute',
      '',
      `
    var token={owner:true};${note('1', "'parent'")}${parameters}
    var result=session.executeFunction('${f.report.id}',instance.parmMap);
    if(token.owner!==true)throw Error('caller replay');
    instance.returnMap.put('CHILD_CODE',result.get('RETURN_CODE'));instance.returnMap.put('INPUTS',result);
    ${note('2', "'tail'")}
    var d=session.getInputDialog();d.addField('Caller value','ALPHA').setValue('tail');d.request('Caller after Input390');
    instance.commit();instance.returnMap.put('RETURN_MESSAGE','Input390 complete');
  `,
    ),
  ];
  let definition = f.definition;
  if (design !== 'Web') {
    const imported = importLegacyFiles({
      name: design + ' typed report',
      files: [
        {
          name: 'typed-report.xeaf',
          base64: Buffer.from(
            design === 'Legacy'
              ? legacyHeaderDetailXml(f.document)
              : exportRuntimeFunctionsXml(f.document),
          ).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      imported.bundle,
      Object.fromEntries(imported.sources.map((s) => [s.document.id, s.tree])),
    );
    definition.documents[0]!.editorSystem = structuredClone(f.document.editorSystem);
    for (const table of f.document.tables) {
      const target = definition.documents[0]!.tables.find((t) => t.id === table.id)!;
      target.scripts = structuredClone(table.scripts);
      target.references = structuredClone(table.references);
    }
  }
  const document = definition.documents[0]!;
  const stages = [
    'Header',
    ...Array.from({ length: design === 'Legacy' ? 1 : 2 }, (_, i) => 'Block' + (i + 1)),
  ].flatMap((binding) =>
    Array.from({ length: binding === 'Header' ? 1 : 2 }, (_, i) => i + 1).flatMap((row) =>
      inputReportPhases.map((phase) => `${binding} row ${row} ${phase}`),
    ),
  );
  return { ...f, definition, document, stages, design, lines, lineEdit };
}
