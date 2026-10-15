import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type ApplicationDefinition,
} from '@xtea/model';
import { numberingFixture } from './numbering';

export function definitionPreviewFixture(prefix = 'Preview') {
  const document = newDocument('runtime', prefix + '-doc', 'プレビュー検証');
  const table = newTable(prefix + '_DATA', '検査データ');
  table.fields = ['ID', 'TITLE', 'SECRET'].map((id) =>
    newField(id, id === 'TITLE' ? '非常に長い項目名'.repeat(8) : id),
  );
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  table.fields[0]!.nullable = false;
  table.scripts = [
    {
      id: 'read-effect',
      name: '読取時の副作用',
      event: 'AR',
      phase: '',
      text: "session.getNextNumber('PLAIN'); throw new Error('PREVIEW_MUST_NOT_READ');",
      attributes: {},
    },
  ];
  document.tables = [table];
  const form = newFunction(prefix + '_FORM', table, 'XF200');
  form.name = '入力画面';
  form.attributes = { Size: '760;700', FutureLayout: 'keep-unknown' };
  form.tabs = [
    { id: 'first', caption: '第一タブ', attributes: { FutureTab: 'keep' } },
    { id: 'second', caption: '第二タブ', attributes: {} },
  ];
  form.fields[1] = {
    ...form.fields[1]!,
    tab: 'first',
    options: 'WIDTH(210),ROWS(4),CAPTION_WIDTH(150),COMMENT(保存前の配置)',
  };
  form.fields[2] = {
    ...form.fields[2]!,
    tab: 'second',
    visible: false,
    options: 'HIDDEN',
    attributes: { FutureField: 'keep' },
  };
  form.buttons = [
    {
      caption: '子の処理を呼び出す'.repeat(7),
      action: `CALL(${prefix}_LIST)`,
      number: '12',
      position: 6,
      attributes: { FutureButton: 'keep' },
    },
  ];
  const list = newFunction(prefix + '_LIST', table, 'XF100');
  list.name = '一覧画面';
  list.attributes.Size = 'AUTO';
  list.columns[0]!.options = 'WIDTH(120)';
  list.columns[2]!.options = 'HIDDEN';
  list.filters = [{ ...list.columns[1]!, options: 'WIDTH(200)' }];
  list.buttons = [{ caption: '戻る', action: 'EXIT', position: 0, number: '2' }];
  const header = newFunction(prefix + '_HEADER', table, 'XF300');
  header.name = '見出し明細';
  header.details = [newDetail('one', table, table), newDetail('two', table, table)];
  header.details[0]!.name = '明細一';
  header.details[1]!.name = '明細二';
  header.details[1]!.buttons = [
    { caption: '見出しを呼ぶ', action: 'HEADER', number: '8', position: 3 },
  ];
  const numbers = numberingFixture(prefix + '_Numbers').numbers;
  document.tables.push(numbers);
  document.attributes.NumberingTable = numbers.id;
  table.fields[0]!.attributes.TypeOptions = 'AUTO_NUMBER(PLAIN)';
  const numbersEdit = newFunction(prefix + '_NumbersEdit', numbers, 'XF200');
  document.functions = [form, list, header, numbersEdit];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  return { definition, document, table, form, list, header, numbers, numbersEdit };
}
