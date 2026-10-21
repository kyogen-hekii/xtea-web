import { newField, newFunction, newTable } from '@xtea/model';
import { batchFixture } from './batch-list';
import { numberingFixture } from './numbering';
import { fieldOptionsFixture } from './field-options';

export function batchGroupingFixture(prefix = 'Grouped') {
  const f = batchFixture(prefix);
  const numbers = numberingFixture(prefix).numbers;
  numbers.fields.find((field) => field.id === 'TXPREFIX')!.nullable = true;
  const header = newTable(prefix + '_Batches', 'バッチ');
  header.fields = [
    {
      ...newField('ID', 'バッチ番号'),
      type: 'BIGINT',
      size: 18,
      nullable: false,
      attributes: { TypeOptions: 'AUTO_NUMBER(PLAIN)' },
    },
    { ...newField('TENANT', '年度'), type: 'CHAR', size: 4, nullable: false },
    { ...newField('GROUP', '分類'), type: 'CHAR', size: 4, nullable: false },
    { ...newField('COMMENT', 'バッチ説明'), size: 20, nullable: false },
  ];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  header.references = [
    {
      id: 'category',
      target: f.groups.id,
      alias: 'batchCategory',
      fields: ['TENANT', 'GROUP'],
      targetFields: ['TENANT', 'CODE'],
      displayFields: ['NAME'],
      enforce: false,
      attributes: {},
    },
  ];
  f.table.fields.push({ ...newField('BATCH_ID', 'バッチ番号'), type: 'BIGINT', size: 18 });
  f.table.references.push({
    id: 'batch',
    target: header.id,
    alias: 'batch',
    fields: ['BATCH_ID'],
    targetFields: ['ID'],
    displayFields: ['COMMENT'],
    enforce: false,
    attributes: { Optional: 'T' },
  });
  f.batch.columns.push({
    source: f.table.id + '.BATCH_ID',
    caption: '',
    options: '',
    visible: true,
  });
  const follow = newFunction(prefix + '_Follow', header, 'XF000');
  follow.table = '';
  follow.scripts = [
    {
      id: 'follow',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "var d=session.getOptionDialog();d.addOption('続行');d.request('バッチ確認');",
    },
  ];
  f.batch.attributes = {
    ...f.batch.attributes,
    BatchTable: header.id,
    BatchKeyFields: 'TENANT;GROUP',
    BatchWithKeyFields: f.table.id + '.TENANT;' + f.table.id + '.GROUP',
    BatchRecordFunction: follow.id,
    BatchRecordFunctionMsg: '作成したバッチを確認する',
  };
  f.batch.batchFields = header.fields.map((field, index) => ({
    source: header.id + '.' + field.id,
    caption: field.name,
    options: '',
    visible: true,
    attributes: { Order: String(index * 10), FutureBatchField: 'retained' },
  }));
  f.document.attributes.NumberingTable = numbers.id;
  f.document.tables.push(numbers, header);
  const headerForm = newFunction(prefix + '_Header', header, 'XF200');
  f.document.functions.push(follow, headerForm);
  f.seed.scripts[0]!.text += `var n=instance.createTableOperator('Insert','${numbers.id}');n.setValueOf('IDNUMBER','PLAIN');n.setValueOf('NRCURRENT',100);n.setValueOf('NRNUMDIGIT',0);n.setValueOf('TXPREFIX','');n.setValueOf('FGWITHCD','F');n.execute();instance.commit();`;
  return { ...f, numbers, header, headerForm, follow };
}

/** A detail function key must not become a key on the separate batch input table. */
export function withIndependentBatchList(f: ReturnType<typeof batchGroupingFixture>) {
  f.table.fields.push({ ...newField('ALT', '明細別キー'), size: 4, nullable: false });
  f.batch.attributes.KeyFields = 'ALT';
  f.batch.columns.push({
    source: f.table.id + '.ALT',
    caption: '明細別キー',
    options: 'HIDDEN',
    visible: false,
  });
  f.header.fields[0]!.id = 'BID';
  f.header.keys[0]!.fields = ['BID'];
  f.table.references.find((ref) => ref.target === f.header.id)!.targetFields = ['BID'];
  for (const fields of [f.batch.batchFields!, f.headerForm.fields])
    fields.find((field) => field.source === f.header.id + '.ID')!.source = f.header.id + '.BID';
  const alt = { ...newField('ALT', 'バッチ別値'), size: 4, nullable: false };
  f.header.fields.push(alt);
  f.batch.batchFields!.push({
    source: f.header.id + '.ALT',
    caption: alt.name,
    options: '',
    visible: true,
  });
  const catalog = newTable(f.document.id + '_BatchChoices', 'バッチ候補');
  catalog.fields = [
    { ...newField('CODE', 'コード'), size: 4, nullable: false },
    newField('NAME', '候補名'),
  ];
  catalog.keys = [{ type: 'PK', fields: ['CODE'] }];
  f.document.tables.push(catalog);
  f.header.references.push({
    id: 'choice',
    target: catalog.id,
    alias: 'batchChoice',
    fields: ['ALT'],
    targetFields: ['CODE'],
    displayFields: ['NAME'],
    enforce: true,
    attributes: {},
  });
  f.batch.batchFields!.push({
    source: 'batchChoice.NAME',
    caption: '独立候補',
    options: 'PROMPT_LIST',
    visible: true,
  });
  f.header.scripts = [
    {
      id: 'initialize-independent',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(!${f.header.id}_ALT.value) ${f.header.id}_ALT.value='A';if(!${f.header.id}_COMMENT.value) ${f.header.id}_COMMENT.value='initialized';`,
    },
  ];
  f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace(
    "op.setValueOf('COUNT',i);",
    "op.setValueOf('ALT','D'+i);op.setValueOf('COUNT',i);",
  );
  f.seed.scripts[0]!.text += `for(var i=0;i<2;i++){var c=instance.createTableOperator('Insert','${catalog.id}');c.setValueOf('CODE',i===0?'A':'B');c.setValueOf('NAME',i===0?'Option A':'Option B');c.execute();}instance.commit();`;
  return f;
}

/** Main and sublist bindings may refer to the same source name, but not the same object. */
export function withSharedBatchCategory(f: ReturnType<typeof batchGroupingFixture>) {
  f.header.references[0]!.alias = 'category';
  f.header.scripts = f.header.scripts.map((script) => ({
    ...script,
    phase: script.phase.replaceAll('batchCategory', 'category'),
  }));
  f.batch.batchFields!.push({
    source: 'category.NAME',
    caption: '共有分類名',
    options: '',
    visible: true,
  });
  f.table.scripts.push({
    id: 'main-category',
    name: '',
    event: 'AR',
    phase: 'AR()',
    attributes: {},
    text: `${f.table.id}_NOTE.value=category_NAME.value;`,
  });
  f.header.scripts.push({
    id: 'batch-category',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: "var previous=instance.getVariant('sharedCategory');if(previous && previous!==category_NAME) throw Error('batch category identity lost');instance.setVariant('sharedCategory',category_NAME);",
  });
  return f;
}

/** Batch BC/AC and detail BU/AU use one simultaneous sublist binding set. */
export function withSimultaneousBatchBindings(f: ReturnType<typeof batchGroupingFixture>) {
  withSharedBatchCategory(f);
  f.header.fields.push({
    ...newField('DETAIL_ID', '明細番号'),
    type: 'INTEGER',
    virtual: true,
  });
  f.batch.batchFields!.push({
    source: f.header.id + '.DETAIL_ID',
    caption: '明細番号',
    options: '',
    visible: true,
  });
  const detail = `var detail=instance.getFieldObjectByID('${f.table.id}','GROUP');if(!detail || detail!==${f.table.id}_GROUP)throw Error('missing detail field');if(!instance.getFieldObjectByID('${f.table.id}','LOCKED') || !instance.getFieldObjectByID('batch','COMMENT'))throw Error('missing hidden or null detail field');`;
  f.header.scripts.push(
    {
      id: 'batch-detail-before',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: detail + `instance.setVariant('BC_DETAIL',detail);`,
    },
    {
      id: 'batch-detail-after',
      name: '',
      event: 'BC',
      phase: 'AR()',
      attributes: {},
      text:
        detail +
        `if(detail!==instance.getVariant('BC_DETAIL'))throw Error('BC detail identity');${f.header.id}_DETAIL_ID.value=${f.table.id}_ID.value;`,
    },
    {
      id: 'batch-detail-created',
      name: '',
      event: 'AC',
      phase: '',
      attributes: {},
      text:
        detail +
        "if(detail!==instance.getVariant('AU_DETAIL'))throw Error('AC detail identity');if(instance.getFieldObjectByID('category','NAME')!==instance.getVariant('sharedCategory'))throw Error('AC batch priority');",
    },
  );
  f.table.scripts.push(
    {
      id: 'detail-batch-entered',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `var batch=instance.getFieldObjectByID('${f.header.id}','COMMENT');if(!batch || batch!==${f.header.id}_COMMENT || !instance.getFieldObjectByID('category','NAME'))throw Error('batch objects missing before BU');var saved=instance.getVariant('ENTRY_BATCH');if(saved && saved!==batch)throw Error('entry batch identity');instance.setVariant('ENTRY_BATCH',batch);`,
    },
    {
      id: 'detail-batch-updated',
      name: '',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `if(instance.getFieldObjectByID('${f.header.id}','COMMENT')!==${f.header.id}_COMMENT)throw Error('missing AU batch field');instance.setVariant('AU_DETAIL',${f.table.id}_GROUP);`,
    },
  );
  return f;
}

/** VALUES/KUBUN prompt lists are scalar choices, including on reference fields. */
export function addBatchChoices(f: ReturnType<typeof batchGroupingFixture>) {
  const codes = fieldOptionsFixture(f.document.id + '_Choice').variants;
  f.document.tables.push(codes);
  f.document.attributes.UserVariantsTable = codes.id;
  const definitions = [
    { ...newField('CHOICE', '一次選択'), attributes: { TypeOptions: 'VALUES(A;B)' } },
    { ...newField('STATUS', '一次区分'), attributes: { TypeOptions: 'KUBUN(STATUS)' } },
  ];
  f.header.fields.push(...definitions);
  f.groups.fields.find((field) => field.id === 'NAME')!.attributes.TypeOptions =
    'VALUES(Alpha;Beta)';
  f.groups.fields.push({
    ...newField('STATUS', '参照区分'),
    attributes: { TypeOptions: 'KUBUN(STATUS)' },
  });
  f.batch.batchFields!.push(
    ...definitions.map((field) => ({
      source: f.header.id + '.' + field.id,
      caption: field.name,
      options: 'PROMPT_LIST',
      visible: true,
    })),
    { source: 'batchCategory.NAME', caption: '参照選択', options: 'PROMPT_LIST', visible: true },
    { source: 'batchCategory.STATUS', caption: '参照区分', options: 'PROMPT_LIST', visible: true },
  );
  f.seed.scripts[0]!.text += `for(var i=0;i<2;i++){ var c=instance.createTableOperator('Insert','${codes.id}');c.setValueOf('IDUSERKUBUN','STATUS');c.setValueOf('KBUSERKUBUN',i===0?'A':'B');c.setValueOf('TXUSERKUBUN',i===0?'受付':'完了');c.setValueOf('SQLIST',i);c.execute();}instance.commit();`;
  return f;
}
