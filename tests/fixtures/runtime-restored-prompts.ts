import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { newField, newFunction, newTable } from '@xtea/model';
import { rowAdditionFixture } from './detail-row-add';

/** Pure unit/browser input: the native case genuinely parses exported XML. */
export function runtimeRestoredPromptFixture(imported = false, references = false) {
  const f = rowAdditionFixture(imported ? 'ImportedPrompts' : 'AuthoredPrompts');
  const counter = newTable('PromptCheckpoints', 'Prompt checkpoints');
  counter.fields = ['ID', 'COUNT'].map((id) => ({
    ...newField(id, id),
    type: 'INTEGER',
    nullable: false,
  }));
  counter.keys = [{ type: 'PK', fields: ['ID'] }];
  f.document.tables.push(counter);
  f.document.functions.push(newFunction('CheckpointEdit', counter, 'XF200'));
  f.child.scripts[0]!.text = `
    var input=session.getInputDialog();
    if(!instance.parmMap.containsKey('INPUT')) {
      input.request('Bootstrap child');instance.returnMap.put('RETURN_CODE','01');
    } else {
      var read=instance.createTableOperator('Select','${counter.id}');read.addKeyValue('ID',1);read.next();
      var write=instance.createTableOperator('Update','${counter.id}');write.addKeyValue('ID',1);
      write.setValueOf('COUNT',Number(read.getValueOf('COUNT'))+1);write.execute();instance.commit();
      var field=input.addField('Chosen','ALPHA',0,'chosen');field.setSize(80);field.setValue(instance.parmMap.get('INPUT'));
      input.setMessage('Header '+instance.parmMap.get('HEADER')${references ? "+' / Ref '+instance.parmMap.get('REF_INPUT')" : ''});
      var accepted=input.request('Scoped prompt child');
      instance.returnMap.put('RETURN_CODE',accepted===-1?'99':'00');
      instance.returnMap.put('VALUE',field.getValue());instance.returnMap.put('ZERO',0);
      ${references ? "instance.returnMap.put('REFERENCE',field.getValue()+' reference');" : ''}
      if(field.getValue()==='MENU') { instance.returnMap.put('RETURN_TO','MENU');instance.returnMap.put('VALUE',{irrelevant:'structured GET after close'}); }
    }
  `;
  const options = (source: string, destination: string, extra = '') =>
    `PROMPT_CALL(${f.child.id}),PROMPT_CALL_TO_PUT(${source}${extra ? ';' + f.header.id + '.TITLE' : ''}),PROMPT_CALL_TO_PUT_TO(INPUT${extra ? ';HEADER' : ''}),PROMPT_CALL_TO_GET(VALUE${extra ? ';ZERO' : ''}),PROMPT_CALL_TO_GET_TO(${destination}${extra ? ';' + extra : ''})`;
  f.edit.fields.find((field) => field.source === f.header.id + '.TITLE')!.options = options(
    f.header.id + '.TITLE',
    f.header.id + '.TITLE',
  );
  f.edit.details[0]!.columns.find((field) => field.source === f.detail.id + '.LABEL')!.options =
    options(f.detail.id + '.LABEL', f.detail.id + '.LABEL', f.detail.id + '.COST');
  f.edit.addRowList!.filters[0]!.options =
    'SCAN,' +
    `PROMPT_CALL(${f.child.id}),PROMPT_CALL_TO_PUT(${f.source.id}.NAME),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(VALUE;ZERO),PROMPT_CALL_TO_GET_TO(${f.source.id}.NAME;${f.source.id}.STATE)`;
  f.edit.addRowList!.filters.push({
    source: f.source.id + '.STATE',
    caption: 'Locked state',
    options: 'NON_EDITABLE,VALUE(Y)',
    visible: true,
  });
  if (references) {
    for (const [table, alias] of [
      [f.header, 'headref'],
      [f.detail, 'rowref'],
    ] as const)
      table.references.push({
        id: alias,
        target: f.dictionary.id,
        alias,
        fields: ['ACCOUNT'],
        targetFields: ['STATE'],
        displayFields: ['DESCRIPTION'],
        enforce: false,
        attributes: { Optional: 'T' },
      });
    f.edit.fields.push({
      source: 'headref.DESCRIPTION',
      caption: 'Header reference',
      options: '',
      visible: true,
    });
    f.edit.details[0]!.columns.push({
      source: 'rowref.DESCRIPTION',
      caption: 'Detail reference',
      options: '',
      visible: true,
    });
    f.edit.addRowList!.filters.push({
      source: 'category.DESCRIPTION',
      caption: 'Filter reference',
      options: 'SCAN',
      visible: true,
    });
    f.edit.fields.find((field) => field.source === f.header.id + '.TITLE')!.options =
      `PROMPT_CALL(${f.child.id}),PROMPT_CALL_TO_PUT(${f.header.id}.TITLE;headref.DESCRIPTION),PROMPT_CALL_TO_PUT_TO(INPUT;REF_INPUT),PROMPT_CALL_TO_GET(VALUE;REFERENCE),PROMPT_CALL_TO_GET_TO(${f.header.id}.TITLE;headref.DESCRIPTION)`;
    f.edit.details[0]!.columns.find((field) => field.source === f.detail.id + '.LABEL')!.options =
      `PROMPT_CALL(${f.child.id}),PROMPT_CALL_TO_PUT(${f.detail.id}.LABEL;${f.header.id}.TITLE;rowref.DESCRIPTION),PROMPT_CALL_TO_PUT_TO(INPUT;HEADER;REF_INPUT),PROMPT_CALL_TO_GET(VALUE;ZERO;REFERENCE),PROMPT_CALL_TO_GET_TO(${f.detail.id}.LABEL;${f.detail.id}.COST;rowref.DESCRIPTION)`;
    f.edit.addRowList!.filters[0]!.options = `SCAN,PROMPT_CALL(${f.child.id}),PROMPT_CALL_TO_PUT(${f.source.id}.NAME;category.DESCRIPTION),PROMPT_CALL_TO_PUT_TO(INPUT;REF_INPUT),PROMPT_CALL_TO_GET(VALUE;ZERO;REFERENCE),PROMPT_CALL_TO_GET_TO(${f.source.id}.NAME;${f.source.id}.STATE;category.DESCRIPTION)`;
  }
  f.document.menus = [{ id: 'MAIN', name: 'Granted prompts', functions: [f.edit.id] }];
  let definition = f.definition;
  f.document.groups = [{ id: 'APP', name: 'Application' }];
  for (const item of [...f.document.tables, ...f.document.functions]) item.group = 'APP';
  for (const fn of f.document.functions)
    for (const [index, button] of fn.buttons.entries()) {
      button.number = String(index + 2);
      button.position = index;
    }
  const xml = imported ? exportLegacyDocumentXml(f.document) : undefined;
  if (xml) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Native restored prompts',
      files: [{ name: 'prompts.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  const document = definition.documents[0]!;
  return {
    ...f,
    definition,
    document,
    xml,
    counter,
    edit: document.functions.find((fn) => fn.id === f.edit.id)!,
    child: document.functions.find((fn) => fn.id === f.child.id)!,
  };
}
