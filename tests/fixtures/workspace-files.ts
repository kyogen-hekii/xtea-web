import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { executionFixture } from './execution';
import type { ApplicationDefinition } from '@xtea/model';

export const workspaceBytes = Buffer.from([0, 255, 128, 13, 10, 0, 65, 66, 239, 187, 191]);
export function workspaceFilesFixture(prefix = 'Workspace', imported = false) {
  const f = executionFixture(prefix);
  f.root.scripts[0]!.text = `
    var live={token:'retained'};
    var op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',1);op.setValueOf('COUNT',7);op.execute();
    if(!session.copyFile('<CURRENT>\\\\in\\\\payload.bin','before.bin'))throw Error('copy before chooser');
    var first=session.showDialogToChooseFile('txt,bin','<CURRENT>\\\\in','payload');
    instance.callFunction('${f.child.id}');
    var nested=instance.returnMap.get('NESTED');
    if(live.token!=='retained')throw Error('VM state lost');
    var second=session.showDialogToChooseFile('bin',session.getFileFolder()+'/in');
    instance.rollback();
    if(!session.existsFile('before.bin'))throw Error('file rolled back with SQL');
    if(!session.copyFile('before.bin','copied.bin') || !session.renameFile('copied.bin','renamed.bin'))throw Error('file effects');
    if(!session.deleteFile('before.bin') || session.deleteFile('before.bin'))throw Error('delete outcome');
    instance.returnMap.put('FIRST',first);instance.returnMap.put('NESTED',nested);instance.returnMap.put('SECOND',second);
    instance.returnMap.put('EXISTS',session.existsFile('renamed.bin'));
    instance.returnMap.put('ROOT',session.getFileFolder());
    instance.returnMap.put('RETURN_MESSAGE','Workspace flow completed');
    instance.commit();
  `;
  f.child.scripts[0]!.text = `
    instance.returnMap.put('NESTED',session.showDialogToChooseFile('txt'));
  `;
  let definition: ApplicationDefinition = f.definition;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [
        {
          name: 'workspace.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  return { ...f, definition, document: definition.documents[0]! };
}
