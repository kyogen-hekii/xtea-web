import { newDocument, newFunction, newTable } from './application';

/** Deliberately independent of a named sample; script must never be evaluated. */
export function diagnosticFixture() {
  const doc = newDocument('runtime', 'DOC', 'Definitions');
  const table = newTable('TABLE', 'Records');
  table.scripts.push({
    id: 'TABLE_SCRIPT',
    name: 'Unanalysed',
    event: '',
    phase: '',
    attributes: {},
    text: 'throw new Error("not executed")',
  });
  doc.tables.push(table);
  const root = newFunction('ROOT', table, 'XF100');
  const child = newFunction('CHILD', table, 'XF300');
  const after = newFunction('AFTER', table, 'XF200');
  const isolated = newFunction('ISOLATED', table, 'XF000');
  root.attributes.DetailFunction = 'CHILD';
  root.buttons.push({ caption: 'Open', action: 'CALL(AFTER)' });
  root.filters.push({
    source: 'TABLE.SEARCH',
    caption: '',
    visible: true,
    options: 'PROMPT_CALL(CHILD)',
  });
  child.attributes.HeaderFunction = 'AFTER';
  child.details.push({
    id: 'TAB',
    name: 'Tab',
    table: 'TABLE',
    headerFields: [],
    keyFields: [],
    columns: [],
    filters: [],
    scripts: [],
    attributes: { DetailFunction: 'ROOT' },
    buttons: [{ caption: 'Call', action: 'CALL(CHILD,INSTANCE_MODE:EDIT)' }],
  });
  after.attributes.FunctionAfterInsert = 'CHILD';
  isolated.scripts.push({
    id: 'BAD',
    name: 'Unsafe',
    event: '',
    phase: '',
    attributes: {},
    text: 'globalThis.__diagnosticsExecuted = true; instance.callFunction("MISSING_SCRIPT")',
  });
  doc.functions.push(root, child, after, isolated);
  doc.menus.push({
    id: 'MENU',
    name: 'Main',
    functions: ['ROOT'],
    options: [{ functionId: 'ROOT', attributes: { Future: 'keep' } }],
  });
  return doc;
}
