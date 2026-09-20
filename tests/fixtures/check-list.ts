import { executionFixture } from './execution';

export function checkListFixture(prefix = 'Checklist') {
  const f = executionFixture(prefix);
  f.document.name = '複数の対象を選んで保存';
  f.root.name = '複数の対象を選んで保存';
  f.root.scripts[0]!.text = `
    var list=session.getCheckListDialog();list.clear();
    list.addRow('C','製造',true);list.addRow('A','営業',true);list.addRow('B','設計');list.sortList();
    var reply=list.request('対象をまとめて選択');
    if(reply!==0) {
      instance.returnMap.put('RETURN_MESSAGE','選択を取り消しました。');
    } else {
      var keys=list.getListSelected().split(';');
      for(var i=0;i<keys.length;i++) {
        var op=instance.createTableOperator('Insert','${f.table.id}');
        // Each invocation appends to this example; IDs do not select platform behavior.
        var query=instance.createTableOperator('Select','${f.table.id}');query.setOrderBy('ID(D)');
        var next=query.next()?Number(query.getValueOf('ID'))+1:1;
        op.setValueOf('ID',next);op.setValueOf('COUNT',1);op.setValueOf('NOTE',keys[i]);op.execute();
      }
      instance.commit();instance.returnMap.put('RETURN_MESSAGE',keys.length+'件を保存しました。');
    }
  `;
  f.document.functions = [f.root, f.document.functions.find((fn) => fn.type === 'XF100')!];
  f.document.menus[0]!.functions = f.document.functions.map((fn) => fn.id);
  return f;
}
