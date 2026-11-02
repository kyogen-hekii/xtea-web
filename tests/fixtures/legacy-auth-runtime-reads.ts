import { newDetail, newField, newFunction, newTable } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { legacyAuthFixture } from './legacy-auth';

/** Identical Web/native definitions exercise the real credential-protected row readers. */
export function legacyRuntimeReadFixture(imported = false, credential = false) {
  const base = legacyAuthFixture();
  const groups = newTable('WorkGroups', 'Work groups');
  groups.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false }];
  groups.keys = [{ type: 'PK', fields: ['ID'] }];
  const table = newTable('AssignedWork', 'Assigned work');
  table.fields = [
    { ...newField('GROUP_ID', 'Group'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('OWNER', 'Owner'), type: 'VARCHAR', size: 5, nullable: false },
    { ...newField('NOTE', 'Note'), type: 'VARCHAR', size: 80, nullable: true },
    { ...newField('ECHO', 'Echo'), type: 'VARCHAR', size: 80, nullable: true, virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['GROUP_ID', 'ID'] }];
  const fetched = credential ? 'TXPASSWORD' : 'TXNAME';
  table.references = [
    {
      id: 'owner',
      target: base.users.id,
      alias: 'OwnerInfo',
      fields: [table.id + '.OWNER'],
      targetFields: ['IDUSER'],
      displayFields: [fetched],
      enforce: false,
      attributes: { Order: '1', Optional: 'F' },
    },
  ];
  const fn = newFunction('ReadWork', table, 'XF100');
  fn.columns.push({
    source: 'OwnerInfo.' + fetched,
    caption: 'Account name',
    options: '',
    visible: true,
  });
  fn.name = 'Read work';
  fn.attributes.InitialListing = 'T';
  const script = (id: string, text: string, event = 'execute', phase = '') => ({
    id,
    name: id,
    text,
    event,
    phase,
    attributes: {},
  });
  fn.scripts = [
    script(
      'nondeclared',
      'AssignedWork_ECHO.setValue(OwnerInfo_TXEMAIL.getValue());',
      'AR',
      'AR(OwnerInfo)',
    ),
  ];
  const evaluator = newFunction('EvaluateWork', table, 'XF000');
  evaluator.name = 'Evaluate work';
  evaluator.table = '';
  evaluator.scripts = [
    script(
      'evaluate',
      `var ev=instance.createTableEvaluator('${table.id}'); if(!ev.next()) throw new Error('Missing work'); instance.returnMap.put('NAME',ev.getValueOf('OwnerInfo_${fetched}')); instance.returnMap.put('RETURN_MESSAGE','Evaluator: '+ev.getValueOf('OwnerInfo_${fetched}'));`,
    ),
  ];
  const edit = newFunction('EditWork', groups, 'XF310');
  edit.name = 'Edit work';
  edit.headerKeys = ['ID'];
  const detail = newDetail('work', groups, table);
  detail.headerFields = ['ID'];
  detail.keyFields = ['GROUP_ID', 'ID'];
  detail.columns = table.fields
    .filter((field) => !field.virtual)
    .map((field) => ({
      source: table.id + '.' + field.id,
      caption: field.name,
      options: '',
      visible: true,
    }));
  detail.columns.push({
    source: 'OwnerInfo.' + fetched,
    caption: 'Account name',
    options: '',
    visible: true,
  });
  edit.details = [detail];
  const open = newFunction('OpenWork', groups, 'XF000');
  open.name = 'Open work';
  open.table = '';
  open.scripts = [
    script('open', `instance.parmMap.put('ID','1'); instance.callFunction('${edit.id}');`),
  ];
  const functions = [fn, evaluator, edit, open];
  base.document.tables.push(groups, table);
  base.document.functions = functions;
  base.document.menus = [
    {
      id: 'MAIN',
      name: 'Work menu',
      functions: functions.map((fn) => fn.id),
      options: functions.map((fn, index) => ({ functionId: fn.id, index: String(index + 1) })),
      attributes: {},
    },
  ];
  let document = base.document;
  let xml: string | undefined;
  if (imported) {
    xml = base.xml.replace(
      '</System>',
      `
      <Table ID="${groups.id}" Name="Work groups"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="ID"/></Table>
      <Table ID="${table.id}" Name="Assigned work"><Field ID="GROUP_ID" Name="Group" Type="INTEGER" Size="8" Nullable="F"/><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="OWNER" Name="Owner" Type="VARCHAR" Size="5" Nullable="F"/><Field ID="NOTE" Name="Note" Type="VARCHAR" Size="80" Nullable="T"/><Field ID="ECHO" Name="Echo" Type="VARCHAR" Size="80" TypeOptions="VIRTUAL" Nullable="T"/><Key Type="PK" Fields="GROUP_ID;ID"/><Refer ToTable="${base.users.id}" TableAlias="OwnerInfo" ToKeyFields="IDUSER" WithKeyFields="${table.id}.OWNER" Fields="${fetched}" Optional="F"/></Table>
      <Function ID="${fn.id}" Name="Read work" Type="XF100" PrimaryTable="${table.id}" InitialListing="T"><Column DataSource="${table.id}.ID" Order="1"/><Column DataSource="${table.id}.OWNER" Order="2"/><Column DataSource="OwnerInfo.${fetched}" Order="3"/><Column DataSource="${table.id}.ECHO" Order="4"/><Script Name="nondeclared" EventP="AR" EventR="AR(OwnerInfo)" Text="${fn.scripts[0]!.text}"/></Function>
      <Function ID="${evaluator.id}" Name="Evaluate work" Type="XF000" Script="${evaluator.scripts[0]!.text}"/>
      <Function ID="${edit.id}" Name="Edit work" Type="XF310" HeaderTable="${groups.id}" HeaderKeyFields="ID" DetailTable="${table.id}" DetailKeyFields="GROUP_ID;ID"><Field DataSource="${groups.id}.ID" Order="1"/><Column DataSource="${table.id}.GROUP_ID" Order="1"/><Column DataSource="${table.id}.ID" Order="2"/><Column DataSource="${table.id}.OWNER" Order="3"/><Column DataSource="${table.id}.NOTE" Order="4"/><Column DataSource="OwnerInfo.${fetched}" FieldOptions="CAPTION(Account name)" Order="5"/></Function>
      <Function ID="${open.id}" Name="Open work" Type="XF000" Script="${open.scripts[0]!.text}"/>
      <Menu ID="MAIN" Name="Work menu">${functions.map((fn, index) => `<Option FunctionID="${fn.id}" Index="${index + 1}"/>`).join('')}</Menu></System>`,
    );
    const { bundle, sources } = importLegacyFiles({
      name: 'Imported runtime reads',
      files: [{ name: 'runtime-reads.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
  }
  return {
    xml,
    document,
    definition: { ...base.definition, documents: [document] },
    users: document.tables.find((item) => item.id === base.users.id)!,
    categories: document.tables.find((item) => item.id === base.categories.id)!,
    variants: document.tables.find((item) => item.id === base.variants.id)!,
    table: document.tables.find((item) => item.id === table.id)!,
    groups: document.tables.find((item) => item.id === groups.id)!,
    fn: document.functions.find((item) => item.id === fn.id)!,
    evaluator: document.functions.find((item) => item.id === evaluator.id)!,
    edit: document.functions.find((item) => item.id === edit.id)!,
    open: document.functions.find((item) => item.id === open.id)!,
  };
}
