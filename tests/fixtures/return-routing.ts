import { newFunction } from '@xtea/model';
import { multiRowFixture } from './multi-row';

export function returnRoutingFixture(prefix = 'ReturnRoute', target: 'root' | 'menu' = 'menu') {
  const f = multiRowFixture(prefix, 3, 'none');
  const middle = newFunction(prefix + '_Middle', f.table, 'XF000');
  middle.name = '子処理';
  middle.scripts = [
    {
      id: 'middle',
      name: 'middle',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    instance.setVariant('held','middle');
    instance.callFunction('${f.selection.id}');
    instance.returnMap.put('MIDDLE_RESUMED',instance.getVariant('held'));
  `,
    },
  ];
  f.root.name = target === 'menu' ? '選んでメニューへ戻る' : '上位の処理へ戻る';
  f.root.scripts[0]!.text =
    f.root.scripts[0]!.text.replace(
      `instance.callFunction('${f.selection.id}');`,
      `instance.parmMap.put('RETURN_TO','${target === 'menu' ? 'MENU' : f.root.id}');instance.callFunction('${middle.id}');`,
    ) +
    `\ninstance.returnMap.put('ROOT_RESUMED',true);
    if(instance.returnMap.get('ID')===0) instance.returnMap.put('RETURN_MESSAGE','指定を解除して戻りました。');`;
  f.selection.buttons.push({ action: 'NULL', caption: '指定を解除して戻る' });
  f.document.functions.push(middle);
  return { ...f, middle };
}
