import { newField, newFunction, newTable } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { legacyAuthFixture } from './legacy-auth';

/** The imported branch imports the actual reference and list, not merely users. */
export function legacyReferenceFixture(imported = false, credential = false, loginScript?: string) {
  const base = legacyAuthFixture();
  const table = newTable('AssignedWork', 'Assigned work');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('OWNER', 'Owner'), type: 'VARCHAR', size: 5, nullable: false },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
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
  const fn = newFunction('AssignedWorkList', table, 'XF100');
  fn.name = 'Assigned work and account name';
  fn.attributes.InitialListing = 'T';
  fn.columns.push({
    source: 'OwnerInfo.' + fetched,
    caption: 'Account name',
    options: '',
    visible: true,
  });
  base.document.tables.push(table);
  base.document.functions = [fn];
  base.document.menus = [
    {
      id: 'MAIN',
      name: 'Work menu',
      functions: [fn.id],
      options: [{ functionId: fn.id, index: '1' }],
      attributes: {},
    },
  ];
  if (loginScript !== undefined)
    base.document.scripts.push({
      id: 'LoginScript',
      name: 'LoginScript',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: loginScript,
    });
  let document = base.document;
  let xml: string | undefined;
  if (imported) {
    xml = base.xml.replace(
      '</System>',
      `<Table ID="${table.id}" Name="Assigned work"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="OWNER" Name="Owner" Type="VARCHAR" Size="5" Nullable="F"/><Key Type="PK" Fields="ID"/><Refer ToTable="${base.users.id}" TableAlias="OwnerInfo" ToKeyFields="IDUSER" WithKeyFields="${table.id}.OWNER" Fields="${fetched}" Optional="F"/></Table><Function ID="${fn.id}" Name="Assigned work and account name" Type="XF100" PrimaryTable="${table.id}" InitialListing="T"><Column DataSource="${table.id}.ID" Order="1"/><Column DataSource="${table.id}.OWNER" Order="2"/><Column DataSource="OwnerInfo.${fetched}" Caption="Account name" Order="3"/></Function><Menu ID="MAIN" Name="Work menu"><Option FunctionID="${fn.id}" Index="1"/></Menu></System>`,
    );
    if (loginScript !== undefined) {
      const attribute = loginScript
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;')
        .replaceAll('\n', '#EOL#');
      xml = xml.replace(/<System\b/, () => `<System LoginScript="${attribute}"`);
    }
    const { bundle, sources } = importLegacyFiles({
      name: 'Imported reference accounts',
      files: [{ name: 'assigned-work.xeaf', base64: Buffer.from(xml).toString('base64') }],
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
    fn: document.functions.find((item) => item.id === fn.id)!,
  };
}
