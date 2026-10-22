import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';

export function runtimePreloadFixture(value = 'first') {
  const document = newDocument('runtime', 'RUNTIME', 'Preload application');
  const table = newTable('ROWS', 'Rows');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const root = newFunction('ROOT', table, 'XF000');
  root.name = 'Run prepared script';
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.getSession().setAttribute('PreloadEffect', '${value}');
      const op=instance.createTableOperator('Insert','ROWS'); op.setValueOf('ID','${value}'); op.execute();
      instance.callFunction('CHILD'); instance.returnMap.put('VERSION','${value}'); instance.commit();`,
    },
  ];
  const child = newFunction('CHILD', table, 'XF000');
  child.name = 'Prepared child';
  child.scripts = [
    {
      id: 'child',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "instance.returnMap.put('CHILD', 'called');",
    },
  ];
  const list = newFunction('LIST', table, 'XF100');
  const bad = newFunction('BAD', table, 'XF290');
  bad.phrases = [{ id: 'phrase', attributes: { Block: 'PARAGRAPH', Value: '&Unknown(kept)' } }];
  const future = newFunction('FUTURE', table, 'XF999');
  document.functions = [root, child, list, bad, future];
  document.menus = [
    {
      id: 'MAIN',
      name: 'Main menu',
      functions: ['ROOT', 'LIST'],
      attributes: {
        FunctionsToBeLoaded: 'ROOT;CHILD;;ROOT;MISSING;BAD;FUTURE',
        FutureMenuSetting: 'keep',
      },
    },
    {
      id: 'OTHER',
      name: 'Other menu',
      functions: ['CHILD'],
      attributes: { FunctionsToBeLoaded: 'CHILD;LIST;ROOT' },
    },
  ];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  return { document, table, root, child, list, bad, future, definition };
}
