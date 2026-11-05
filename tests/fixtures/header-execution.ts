import { newDetail, newFunction, type ModelScript } from '@xtea/model';
import { headerDetailFixture } from './header-detail';

export const headerRule = (text: string, event = 'AR', phase = ''): ModelScript => ({
  id: 'rule',
  name: 'rule',
  event,
  phase,
  attributes: event === 'BR' ? { ReadScope: 'QUERY' } : {},
  text,
});

export function headerExecutionFixture(prefix = 'HeaderFlow') {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const [table, rows] = document.tables;
  const header = document.functions.find((fn) => fn.type === 'XF300')!;
  const edit = document.functions.find((fn) => fn.id === prefix + '_PROJECT_EDIT')!;
  const child = newFunction(prefix + '_CHILD', table!, 'XF000');
  child.name = '子の処理';
  child.scripts = [
    headerRule(
      "instance.parmMap.put('CHILD_CHANGED', 'yes'); instance.returnMap.put('RETURN_CODE', instance.parmMap.get('CHILD_CODE') || '00');",
      'execute',
    ),
  ];
  const root = newFunction(prefix + '_START', table!, 'XF000');
  root.name = '見出し・明細の呼出';
  root.scripts = [
    headerRule(
      `
    instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A');
    instance.callFunction('${header.id}');
  `,
      'execute',
    ),
  ];
  header.attributes.HeaderFunction = edit.id;
  // The original lists a non-first tab on selection only when InitialListing is set; the notes
  // tab opts in so existing switch-then-select scenarios keep their rows on the shared fixture.
  header.details[1]!.attributes.InitialListing = 'T';
  for (const detail of header.details) {
    detail.attributes.DetailFunction = child.id;
    detail.buttons = [
      { caption: '見出しを編集', action: 'HEADER', number: '2', position: 4 },
      { caption: '子の追加処理', action: 'ADD', number: '3', position: 1 },
      { caption: '子を呼び出す', action: `CALL(${child.id},EXTRA:call)`, number: '8', position: 3 },
      { caption: '終了する', action: 'EXIT', number: '10', position: 6 },
    ];
  }
  document.functions.unshift(root);
  document.functions.push(child);
  return { definition, document, table: table!, rows: rows!, header, edit, child, root };
}

/** Shared unit/browser definition input for native ADD argument ownership. */
export function headerAddMapCase(
  m: ReturnType<typeof headerExecutionFixture>,
  mode: 'rebound' | 'values' | 'structure',
) {
  const expectedKeep = mode === 'rebound' ? 'kept' : 'changed';
  const checkArguments = `
    var p=instance.parmMap;
    if(String(p.get('TENANT'))!=='0' || p.get('CODE')!=='A' || p.get('KEEP')!=='${expectedKeep}' || p.containsKey('DAY') || p.get('HELD')!==p.get('ALIAS') || p.get('HELD').count!==2)throw Error('ADD parent arguments lost');
  `;
  m.root.scripts[0]!.text = `instance.parmMap.put('TENANT','0');instance.parmMap.put('CODE','A');instance.parmMap.put('KEEP','kept');instance.parmMap.put('HELD',{count:1});instance.callFunction('${m.header.id}');if(instance.returnMap.get('ADD_MAP_OK')!==true)throw Error('ADD verification did not run');instance.returnMap.put('RETURN_MESSAGE','ADD Map verified');`;
  m.header.scripts.push(
    {
      ...headerRule(
        `
        if(instance.getVariant('add-parent-map')) {
          ${checkArguments}
          if(p!==instance.getVariant('add-parent-map') || p.get('HELD')!==instance.getVariant('add-held'))throw Error('ADD parent aliases changed');
          var invalidated=false;try{instance.getVariant('add-iterator').next();}catch(error){if(!String(error).includes('ConcurrentModification'))throw error;invalidated=true;}
          if(invalidated!==${mode === 'structure'})throw Error('ADD iterator history changed');
          instance.returnMap.put('ADD_MAP_OK',true);
        }
      `,
        'BR',
      ),
      id: 'verify-add-map',
    },
    {
      ...headerRule(
        `
        if(!instance.getVariant('add-parent-map')) {
          instance.parmMap.put('ALIAS',instance.parmMap.get('HELD'));
          instance.setVariant('add-parent-map',instance.parmMap);
          instance.setVariant('add-held',instance.parmMap.get('HELD'));
          instance.setVariant('add-iterator',instance.parmMap.keySet().iterator());
        }
      `,
        'AR',
        'AR()',
      ),
      id: 'retain-add-map',
    },
  );
  m.child.scripts[0]!.text =
    mode === 'rebound'
      ? checkArguments + "instance.returnMap.put('RETURN_CODE','20');"
      : `instance.parmMap.put('KEEP','changed');instance.parmMap.get('HELD').count=2;${mode === 'structure' ? "instance.parmMap.put('TEMP',1);instance.parmMap.remove('TEMP');" : ''}instance.returnMap.put('RETURN_CODE','20');`;
  if (mode !== 'rebound') return m.child;

  // An unrelated date-key header forces the ADD callee to rebind its arguments.
  const notes = m.document.tables[2]!;
  const inquiry = newFunction(m.header.id + '_ADD_KEYS', notes, 'XF300');
  inquiry.name = '追加先の照会';
  inquiry.details = [newDetail('added-notes', notes, notes)];
  inquiry.details[0]!.buttons = [
    { caption: '子照会を閉じる', action: 'EXIT', number: '10', position: 6 },
  ];
  // Mutating an aliased object in the old argument graph must still reach the parent.
  inquiry.scripts = [headerRule("instance.returnMap.get('HELD').count=2;", 'BR')];
  m.document.functions.push(inquiry);
  m.header.details[0]!.attributes.DetailFunction = inquiry.id;
  return inquiry;
}
