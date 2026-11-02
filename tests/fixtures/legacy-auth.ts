import { newField, newFunction, newTable } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { executionFixture } from './execution';

/** Unrelated generic legacy controls; IDs are content, never platform dispatch. */
export function legacyAuthFixture(imported = false) {
  const f = executionFixture('LegacyAccounts');
  const users = newTable('PeopleControl', '利用者');
  users.fields = [
    'IDUSER',
    'TXPASSWORD',
    'DTVALID',
    'DTEXPIRE',
    'TXNAME',
    'NREMPLOYEE',
    'TXEMAIL',
    'TXMENUS',
  ].map((id) => ({
    ...newField(id, id),
    type: id.startsWith('DT') ? 'DATE' : 'VARCHAR',
    size: id === 'IDUSER' ? 5 : 128,
    nullable: id === 'DTEXPIRE',
  }));
  users.keys = [{ type: 'PK', fields: ['IDUSER'] }];
  const categories = newTable('CalendarKinds', 'カレンダー区分');
  categories.fields = [
    { ...newField('IDUSERKUBUN', '区分'), type: 'VARCHAR', size: 32, nullable: false },
  ];
  categories.keys = [{ type: 'PK', fields: ['IDUSERKUBUN'] }];
  const variants = newTable('RuntimeSettings', '設定');
  variants.fields = ['IDVARIANT', 'TXVALUE'].map((id) => ({
    ...newField(id, id),
    type: 'VARCHAR',
    size: 32,
    nullable: false,
  }));
  variants.keys = [{ type: 'PK', fields: ['IDVARIANT'] }];
  const controls = [users, categories, variants];
  const xml = `<System ID="OriginalAccounts" Name="Imported accounts" UserTable="${users.id}" UserVariantsTable="${categories.id}" VariantsTable="${variants.id}">${controls.map((table) => `<Table ID="${table.id}" Name="${table.name}">${table.fields.map((field) => `<Field ID="${field.id}" Name="${field.name}" Type="${field.type}" Size="${field.size}" Nullable="${field.nullable ? 'T' : 'F'}"/>`).join('')}<Key Type="PK" Fields="${table.keys[0]!.fields.join(';')}"/></Table>`).join('')}</System>`;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Legacy credentials',
      files: [{ name: 'accounts.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
    document.tables.push(...f.document.tables);
    document.functions = f.document.functions;
    document.menus = f.document.menus;
    f.document = document;
    f.definition.documents = [document];
  } else {
    f.document.tables.push(...controls);
    Object.assign(f.document.attributes, {
      UserTable: users.id,
      UserVariantsTable: categories.id,
      VariantsTable: variants.id,
    });
  }
  const editor = newFunction('PeopleMaintenance', users, 'XF200');
  f.document.functions.push(editor);
  f.document.scripts = [
    {
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('LoginName',session.getUserName());",
    },
  ];
  return { ...f, users, categories, variants, editor, xml };
}
