import { headerExecutionFixture, headerRule } from './header-execution';

/**
 * E11 明細行呼出のEditor受入用。既存の共通呼出fixtureを基底に、
 * 子の受け取った引数と親の返信値を過程ログで観測できるようにする。
 * 明細選択時の初期状態は取込を想定した「機能呼出＋ParmType既定(KEYS)」。
 */
export function detailCallEditorFixture(prefix = 'CallE11') {
  const m = headerExecutionFixture(prefix);
  m.child.scripts = [
    headerRule(
      `instance.setProcessLog('child=' + JSON.stringify(instance.parmMap));
    instance.returnMap.put('RETURN_CODE', '00');`,
      'execute',
    ),
  ];
  m.root.scripts = [
    headerRule(
      `instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A');
    var result = instance.callFunction('${m.header.id}');
    instance.returnMap.putAll(result);
    instance.setProcessLog('row RC=[' + String(instance.returnMap.get('RETURN_CODE') ?? '') + ']');
    instance.setProcessLog('row CODE=[' + String(instance.returnMap.get('${prefix}_PROJECT.CODE') ?? '') + ']');
    instance.setProcessLog('row TEXT=[' + String(instance.returnMap.get('${prefix}_NOTE.TEXT') ?? '') + ']');`,
      'execute',
    ),
  ];
  return { ...m, prefix };
}
