import {
  newDetail,
  newDocument,
  newField,
  newFunction,
  newTable,
  type ModelScript,
} from '@xtea/model';

/**
 * E09 構文検査のEditor受入用。同じ名前でIDだけが違う2本のスクリプトをXF000起動処理に置き、
 * 結果の識別・絞り込みとUnicode位置の確認を同じ画面で行えるようにする。
 * 片方だけ意図的な構文エラー（日本語＋サロゲートペアの後）を含む。
 */
export function scriptSyntaxFixture(prefix = 'SynChk') {
  const document = newDocument('runtime', prefix, '構文検査の定義');
  const table = newTable(prefix + '_LOG', 'ログ');
  table.fields = [
    { ...newField('ID', '番号'), nullable: false, type: 'CHAR', size: 8 },
    { ...newField('DAY', '日付'), type: 'DATE', size: 10, nullable: false },
    { ...newField('NOTE', 'メモ'), size: 1000 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const edit = newFunction(prefix + '_EDIT', table, 'XF200');
  const launcher = newFunction(prefix + '_START', table, 'XF000');
  launcher.name = '起動処理';
  const valid: ModelScript = {
    id: prefix + '_VALID',
    name: '同じ名前のルール',
    event: 'execute',
    phase: '',
    text: "var ok = '構文は正しい';",
    // 取込定義にしか存在しない未知の属性。検査・保存・再読込で欠落しないこと。
    attributes: { LegacyNote: 'Web外の設定' },
  };
  const broken: ModelScript = {
    id: prefix + '_BROKEN',
    name: '同じ名前のルール',
    event: 'execute',
    phase: '',
    text: 'const 名 = "😀"; const x = ;',
    attributes: {},
  };
  launcher.scripts = [valid, broken];
  // 明細パネルのスクリプト検査も同じ契約で動くことを見るためのXF300。
  const header = newFunction(prefix + '_HDR', table, 'XF300');
  const detail = newDetail(prefix + '_DETAIL', table, table);
  detail.scripts = [
    {
      id: prefix + '_DETAIL_BROKEN',
      name: '同じ名前のルール',
      event: 'BR;AR',
      phase: 'AR()',
      text: 'var y = ;',
      attributes: {},
    },
  ];
  header.details = [detail];
  document.tables = [table];
  document.functions = [edit, header, launcher];
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    edit,
    header,
    detail,
    launcher,
    valid,
    broken,
  };
}
