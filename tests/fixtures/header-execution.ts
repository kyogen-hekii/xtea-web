import { newFunction, type ModelScript } from '@xtea/model';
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
    var result = instance.callFunction('${header.id}');
    instance.returnMap.putAll(result);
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
