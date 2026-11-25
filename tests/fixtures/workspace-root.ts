import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { newFunction } from '@xtea/model';
import { headerExecutionFixture, headerRule } from './header-execution';
import { headerReadCountNativeXml } from './header-read-count';

export function workspaceRootFixture(
  imported: boolean,
  configure?: (fixture: ReturnType<typeof headerExecutionFixture>) => void,
) {
  const fixture = headerExecutionFixture('WorkspaceRoot');
  const { root, child, table, header } = fixture;
  const write = (title: string) => `
    var op=instance.createTableOperator('Update','${table.id}');
    op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','${title}');
    if(op.execute()!==1) throw Error('expected one write');`;
  const list = newFunction('WorkspaceList', table, 'XF110');
  list.attributes.InitialListing = 'T';
  list.columns = [{ source: table.id + '.TITLE', caption: 'Title', options: '', visible: true }];
  list.scripts = [headerRule("instance.returnMap.put('RETURN_CODE','99');", 'BR', 'BR()')];
  fixture.document.functions.push(list);
  root.scripts[0]!.text = write('A');
  child.scripts[0]!.text = `
    var mode=instance.parmMap.get('MODE');
    if(mode==='rewind') instance.rollback();
    var op=instance.createTableOperator('Select','${table.id}');
    op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');
    if(!op.next()) throw Error('expected one row');
    instance.returnMap.put('TITLE',String(op.getValueOf('TITLE')));
    if(mode==='commit') instance.commit();`;
  header.details[0]!.scripts = [
    headerRule(
      `
    if(instance.parmMap.get('TENANT')===null) {
      var before=instance.createTableOperator('Select','${table.id}');
      before.addKeyValue('TENANT',2026);before.addKeyValue('CODE','A');
      if(!before.next() || String(before.getValueOf('TITLE'))!=='seed') throw Error('U2 did not rewind A before detail BR');
      instance.returnMap.put('REWIND_SEEN',true);
    }
    ${write('B')}`,
      'BR',
    ),
  ];
  configure?.(fixture);
  let definition = fixture.definition;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'workspace-roots',
      files: [
        {
          name: 'workspace-roots.xeaf',
          base64: Buffer.from(headerReadCountNativeXml(fixture)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((entry) => [entry.document.id, entry.tree])),
    );
  }
  return {
    definition,
    document: definition.documents[0]!,
    header,
    list,
    writer: root.id,
    read: child.id,
    edit: fixture.edit.id,
    key: { TENANT: '2026', CODE: 'A' },
  };
}
