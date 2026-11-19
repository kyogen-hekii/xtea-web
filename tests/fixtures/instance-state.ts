import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { batchFixture } from './batch-list';
import { headerDetailFixture } from './header-detail';

const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

// Native shared statements follow each completed nonempty body, while these
// declarations are already visible inside that body (including the first one).
const shared = script(
  'shared',
  'ScriptFunctions',
  '',
  `var sharedLoads=(sharedLoads||0)+1;
   function sharedState(){return sharedLoads||0;}
   function expectSharedCount(expected,where){
     if(sharedState()!==expected) throw Error(where+': shared runs '+sharedState()+' != '+expected);
   }`,
);

const freshDynamic = `
    var freshBefore=sharedState();
    instance.executeScript("instance.setVariant('fresh',1);");
    expectSharedCount(freshBefore+1,'first dynamic');
    instance.executeScript("instance.setVariant('fresh',2);");
    expectSharedCount(freshBefore+2,'second dynamic');
    if(instance.getVariant('fresh')!==2) throw Error('dynamic cached stale text');
`;

/** A shared dynamic continuation, exercising the actual owning invocation, not a mock control. */
function continuation(binding: string, table: string, field: string, child: string) {
  return `
    var held=instance.getFieldObjectByID('${table}','${field}');
    if(held!==${binding}) throw Error('lookup identity');
    if(instance.getVariant('absent')!=='' || instance.getFieldObjectByID('${table}','absent')!==null) throw Error('missing API values');
    if(instance.getVariant('object')==='') { instance.setVariant('object',{field:held}); instance.setVariant('null',null); }
    if(instance.getVariant('object').field!==held || instance.getVariant('null')!==null) throw Error('retained API values');
    if(held.value==='wait' && !instance.getVariant('waited')) {
      instance.setVariant('waited',true);
      var waitSharedBefore=sharedState();
      instance.executeScript(${JSON.stringify(`
        var dynamicGlobal=17;
        var d=session.getInputDialog(); d.clear(); var input=d.addField('Answer','ALPHA');
        d.request('Instance input');
        var answer=input.getValue();
        instance.callFunction('${child}');
        if(dynamicGlobal!==17 || held!==instance.getVariant('object').field || held!==instance.getFieldObjectByID('${table}','${field}')) throw Error('wait lost VM');
        expectSharedCount(waitSharedBefore,'wait/child before dynamic suffix');
        instance.returnMap.put('CHILD_CODE',instance.returnMap.get('RETURN_CODE'));
        held.setValue(String(answer)+' / '+instance.returnMap.get('RETURN_CODE'));
      `)});
      if(dynamicGlobal!==17) throw Error('dynamic global lost');
      expectSharedCount(waitSharedBefore+1,'resumed dynamic suffix');
      instance.returnMap.put('WAITED',true);
    }
    var completionSharedBefore=sharedState();
    if(instance.executeScript("instance.setVariant('voidEffect',true); 42;")!==undefined || instance.getVariant('voidEffect')!==true) throw Error('executeScript must return void');
    expectSharedCount(completionSharedBefore+1,'normal dynamic completion');
    instance.executeScript("instance.setVariant('failureEffect',true); throw Error('ordinary dynamic error');");
    if(instance.getVariant('failureEffect')!==true) throw Error('dynamic side effect lost');
    expectSharedCount(completionSharedBefore+1,'dynamic exception skips suffix');
    if(held.value==='reject') held.setError('correct and retry');
  `;
}

export function instanceBatchFixture(prefix = 'StateBatch') {
  const f = batchFixture(prefix);
  const child = newFunction(prefix + '_Child', f.groups, 'XF200');
  child.name = 'Instance child';
  child.scripts = [
    script(
      'isolation',
      'BC',
      'AR()',
      `
    if(instance.getVariant('object')!=='' || typeof dynamicGlobal!=='undefined') throw Error('parent leaked into child');
    instance.setVariant('object','child only');
  `,
    ),
  ];
  f.document.functions.push(child);
  f.document.scripts.push({ ...shared });
  f.batch.scripts = [
    script(
      'main',
      'AR',
      'AR()',
      `
      if(!${f.table.id}_NOTE.isEditable()) {
        var mainSharedBefore=sharedState();
        if(typeof mainDynamic==='undefined') expectSharedCount(0,'first main body precedes shared');
        instance.executeScript(typeof mainDynamic==='undefined' ? "var mainDynamic=(typeof mainDynamic==='undefined'?0:mainDynamic)+1;" : "mainDynamic+=1000;");
        expectSharedCount(mainSharedBefore+1,'cached main dynamic');
        instance.returnMap.put('MAIN_COUNT',mainDynamic);
        instance.returnMap.put('MAIN_SHARED',sharedState());
      }
    `,
    ),
    script(
      'edit',
      'BU',
      'AR()',
      `
      ${freshDynamic}
      ${continuation(f.table.id + '_NOTE', f.table.id, 'NOTE', child.id)}
    `,
    ),
  ];
  return { ...f, child };
}

export function instanceAggregateFixture(prefix = 'StateAggregate') {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const header = document.tables[0]!;
  const detail = document.tables[1]!;
  const fn = document.functions.find((item) => item.type === 'XF310')!;
  const child = document.functions.find((item) => item.id === prefix + '_NOTE_EDIT')!;
  child.name = 'Instance child';
  child.scripts = [
    script(
      'isolation',
      'BC',
      'AR()',
      `
    if(instance.getVariant('object')!=='' || typeof dynamicGlobal!=='undefined') throw Error('parent leaked into child');
    instance.setVariant('object','child only');
  `,
    ),
  ];
  document.scripts.push({ ...shared });
  fn.scripts = [
    script(
      'header',
      'BU',
      'AR()',
      `
    ${continuation(header.id + '_TITLE', header.id, 'TITLE', child.id)}
    instance.returnMap.put('HEADER_SHARED',sharedState());
  `,
    ),
  ];
  fn.details[0]!.scripts = [
    script(
      'detail',
      'BU',
      'AR()',
      `
    var key='row:'+${detail.id}_SEQ.value;
    if(instance.getVariant(key)==='') instance.setVariant(key,${detail.id}_LABEL);
    if(instance.getVariant(key)!==${detail.id}_LABEL || instance.getFieldObjectByID('${header.id}','TITLE')!==instance.getVariant('object').field) throw Error('row/header identity lost');
    ${freshDynamic}
  `,
    ),
  ];
  const root = newFunction(prefix + '_Root', header, 'XF000');
  root.name = 'Instance aggregate caller';
  root.scripts = [
    script(
      'call',
      'execute',
      '',
      `
    instance.setVariant('object','caller');
    instance.callFunction('${fn.id}');
    if(instance.getVariant('object')!=='caller') throw Error('child leaked into caller');
  `,
    ),
  ];
  document.functions.push(root);
  return { definition, document, header, detail, fn, child, root };
}

/** XF310 initializes all header reference fields before BR, including hidden and virtual ones. */
export function instanceReferenceAggregateFixture(prefix = 'ReferenceAggregate') {
  const f = instanceAggregateFixture(prefix);
  const reference = newTable(prefix + '_LOOKUP', 'Lookup');
  reference.fields = [
    { ...newField('CODE', 'Code'), type: 'CHAR', size: 8, nullable: false },
    newField('NAME', 'Lookup name'),
    { ...newField('NUMBER', 'Lookup number'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('DAY', 'Lookup day'), type: 'DATE', size: 10 },
    { ...newField('NEXT', 'Next lookup'), type: 'CHAR', size: 8 },
    { ...newField('VIRTUAL', 'Virtual lookup'), virtual: true },
  ];
  reference.keys = [{ type: 'PK', fields: ['CODE'] }];
  f.document.tables.push(reference);
  const referenceEdit = newFunction(prefix + '_LOOKUP_EDIT', reference, 'XF200');
  f.document.functions.push(referenceEdit);
  const link = { ...newField('REF_CODE', 'Lookup code'), type: 'CHAR', size: 8 };
  f.header.fields.push(link);
  f.document.functions
    .find((fn) => fn.id === prefix + '_PROJECT_EDIT')!
    .fields.push({
      source: f.header.id + '.' + link.id,
      caption: link.name,
      options: '',
      visible: true,
    });
  for (const [alias, fields] of [
    ['lookup', ['REF_CODE']],
    ['fallback', ['lookup.NEXT']],
  ] as const) {
    f.header.references.push({
      id: alias,
      alias,
      target: reference.id,
      fields: [...fields],
      targetFields: ['CODE'],
      displayFields: ['NAME', 'NUMBER', 'DAY', 'VIRTUAL'],
      enforce: false,
      attributes: { Optional: 'T' },
    });
    f.fn.fields.push({
      source: alias + '.NAME',
      caption: alias + ' name',
      options: '',
      visible: true,
    });
  }
  f.fn.scripts.unshift(
    script(
      'reference-before-read',
      'BR',
      '',
      `
      var count=(instance.getVariant('referenceReadCount')||0)+1;
      instance.setVariant('referenceReadCount',count);
      instance.returnMap.put('BR_COUNT',count);
      var refs=instance.getVariant('headerReferences')||{};
      for(var alias of ['lookup','fallback']) {
        for(var field of ['CODE','NAME','NUMBER','DAY','NEXT','VIRTUAL']) {
          var cell=instance.getFieldObjectByID(alias,field), key=alias+'.'+field;
          if(cell===null) throw Error('BR missing reference '+key);
          if(cell.getValue()!==cell.getNullValue()) throw Error('BR exposed previous reference '+key);
          if(refs[key] && (refs[key]!==cell || cell.marker!==key || cell.getColor()!=='red')) throw Error('reference identity/state lost '+key);
          if(refs[key] && refs[key]===refs[(alias==='lookup'?'fallback':'lookup')+'.'+field]) throw Error('reference aliases mixed');
          cell.marker=key; cell.setColor('red'); refs[key]=cell;
        }
        instance.getFieldObjectByID(alias,'VIRTUAL').setValue('BR seed '+count);
      }
      instance.setVariant('headerReferences',refs);
    `,
    ),
    script(
      'reference-keys',
      'BU',
      'BR()',
      `
      var sequence=instance.parmMap.get('REFERENCE_SEQUENCE');
      if(Array.isArray(sequence)) ${f.header.id}_REF_CODE.setValue(sequence[instance.getVariant('referenceReadCount')-1]);
    `,
    ),
  );
  f.fn.scripts.push(
    script(
      'reference-after-read',
      'BU',
      'AR()',
      `
      var refs=instance.getVariant('headerReferences');
      for(var alias of ['lookup','fallback']) {
        for(var field of ['CODE','NAME','NUMBER','DAY','NEXT','VIRTUAL']) {
          if(refs[alias+'.'+field]!==instance.getFieldObjectByID(alias,field)) throw Error('reference replaced after read');
        }
        if(instance.getFieldObjectByID(alias,'VIRTUAL').getValue()!=='BR seed '+instance.getVariant('referenceReadCount')) throw Error('BR virtual assignment lost '+alias+': '+instance.getFieldObjectByID(alias,'VIRTUAL').getValue());
      }
      if(lookup_CODE.getValue()!=='' && lookup_NAME.getOldValue()!==lookup_NAME.getValue()) throw Error('reference DB snapshot lost');
    `,
    ),
  );
  return { ...f, reference, referenceEdit };
}
