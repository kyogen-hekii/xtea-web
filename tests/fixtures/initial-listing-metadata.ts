import { newFunction } from '@xtea/model';
import { fieldOptionsFixture } from './field-options';

/** Metadata-only setup: one dynamic default, KUBUN choices and a BOOLEAN empty false code. */
export function initialListingMetadataFixture(prefix = 'Preflight') {
  const f = fieldOptionsFixture(prefix);
  f.list.filters[0]!.options = 'EQ,VALUE(SESSION_ATTRIBUTE:InitialState)';
  f.document.scripts = [
    {
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('InitialState','A');session.setAttribute('ListReads','0');",
    },
  ];
  f.list.scripts = [
    {
      id: 'read',
      name: 'read',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: "session.setAttribute('ListReads',String(Number(session.getAttribute('ListReads'))+1));",
    },
  ];
  const root = newFunction(prefix + '_Start', f.table, 'XF000');
  root.table = '';
  root.name = '候補一覧を呼び出す';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${f.list.id}');`,
    },
  ];
  f.document.functions.push(root);
  return { ...f, root };
}
