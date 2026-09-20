import { executionFixture } from './execution';

export function buttonsFixture(prefix = 'Buttons') {
  const fixture = executionFixture(prefix);
  const form = fixture.document.functions.find((fn) => fn.type === 'XF200')!;
  form.name = '番号付きボタンの単票';
  form.buttons = [
    { caption: '終了する', action: 'EXIT', number: '10', position: 6 },
    { caption: '変更する', action: 'EDIT', number: '2', position: 4 },
    { caption: '複写する', action: 'COPY', number: '3', position: 1 },
    { caption: '削除', action: 'DELETE', number: '8', position: 3 },
  ];
  fixture.root.name = 'ボタン指定を試す';
  fixture.root.scripts[0]!.text = `
    var find=instance.createTableOperator('Select','${fixture.table.id}');find.addKeyValue('ID',1);
    if(!find.next()) { var row=instance.createTableOperator('Insert','${fixture.table.id}'); row.setValueOf('ID',1);row.setValueOf('COUNT',2);row.setValueOf('NOTE','ボタン指定の動作例');row.execute();instance.commit(); }
    instance.parmMap.put('ID',1);
    if(!instance.parmMap.containsKey('DISABLED_BUTTON_LIST')) instance.parmMap.put('DISABLED_BUTTON_LIST','2,8');
    instance.callFunction('${form.id}');
  `;
  return { ...fixture, form };
}
