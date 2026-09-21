import { newFunction, type ModelScript, type ModelTable } from '@xtea/model';
import { headerDetailFixture } from './header-detail';

export const keyRule = (text: string, event = 'AR', phase = ''): ModelScript => ({
  id: 'rule',
  name: 'rule',
  event,
  phase,
  attributes: {},
  text,
});

/** Header/tables of the shared fixture plus an XF000 root that opens the inquiry without keys. */
export function headerKeyInputFixture(prefix = 'KeyFlow') {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const table = document.tables[0] as ModelTable;
  const header = document.functions.find((fn) => fn.type === 'XF300')!;
  const root = newFunction(prefix + '_KEYSTART', table, 'XF000');
  root.name = 'キー入力からの呼出';
  root.scripts = [
    keyRule(
      `var result = instance.callFunction('${header.id}'); instance.returnMap.putAll(result);`,
      'execute',
    ),
  ];
  // The runner preselects the first function, so the key-input entry point comes first.
  document.functions.unshift(root);
  return { definition, document, table, header, root };
}
