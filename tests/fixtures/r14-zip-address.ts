import { randomUUID } from 'node:crypto';
import { newField } from '@xtea/model';
import { recordExecutionFixture } from './record-execution';

export function zipAddressFixture(prefix = 'Postal') {
  const f = recordExecutionFixture(prefix);
  const postal = (id: string) => ({
    ...newField(id, id),
    size: 8,
    attributes: { TypeOptions: 'ZIPNO' },
  });
  const address = (id: string) => ({
    ...newField(id, id),
    type: 'VARCHAR',
    size: 200,
    attributes: { TypeOptions: 'ZIPADRS' },
  });
  f.table.fields.push(
    postal('ZIP'),
    newField('HIDDEN', 'Hidden'),
    address('ADDRESS'),
    postal('ZIP2'),
    { ...address('READONLY'), attributes: { TypeOptions: 'ZIPADRS', NoUpdate: 'T' } },
    postal('ZIP3'),
    address('DISABLED'),
  );
  const tab = randomUUID();
  f.form.tabs = [{ id: tab, caption: '住所タブ', attributes: {} }];
  f.form.fields = [
    { source: f.table.id + '.ID', caption: '番号', visible: true, options: '' },
    { source: f.table.id + '.TITLE', caption: '件名', visible: true, options: '' },
    { source: f.table.id + '.ZIP', caption: '郵便番号', visible: true, options: '' },
    { source: f.table.id + '.HIDDEN', caption: 'Hidden', visible: false, options: 'HIDDEN' },
    ...['ADDRESS', 'ZIP2', 'READONLY', 'ZIP3', 'DISABLED'].map((id) => ({
      source: f.table.id + '.' + id,
      caption: id === 'ADDRESS' ? '住所' : id,
      visible: true,
      options: '',
      tab,
    })),
  ];
  f.table.scripts = [
    {
      id: 'retain',
      name: 'retain',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `instance.setVariant('addressField',${f.table.id}_ADDRESS);${f.table.id}_DISABLED.setEnabled(false);`,
    },
    {
      id: 'old',
      name: 'old',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${f.table.id}_ADDRESS!==instance.getVariant('addressField') || ${f.table.id}_ADDRESS.oldValue!=='before address')throw Error('address old value/identity lost');if(${f.table.id}_TITLE.value==='reject')${f.table.id}_TITLE.setError('retry postal');`,
    },
  ];
  f.root.scripts[0]!.text = `instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');`;
  return { ...f, tab };
}
