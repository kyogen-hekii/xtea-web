import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  attachProcedureTool,
  editProcedureOperations,
  nativeDefinitionsOf,
  procedureAssociations,
  protocolOf,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

function importXml(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'links',
    files: [{ name: 'links.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
test('storage reload and native reimport preserve canonical association order, operations, unknown subtree and source metadata', () => {
  const definition = importXml(
    '<System><Task ID="T"><TaskAction SortKey="0010" IndentLevel="0"><TaskFunctionIO FunctionID="F" IOID="0" IOIDSeq="" SortKey="0010" Operations="before" Custom="retained"><Future Value="yes"/></TaskFunctionIO></TaskAction></Task><Function ID="F" Name="function"><IOSpool ID="S" Name="print"/></Function></System>',
  );
  let document = definition.documents[0]!;
  const task = nativeDefinitionsOf(document).entries.find((entry) => entry.kind === 'Task')!;
  const action = protocolOf(document, task.id).rows[0]!.action;
  const original = procedureAssociations(document, task.id, action.id)[0]!.entry;
  const io = nativeDefinitionsOf(document).entries.find((entry) => entry.kind === 'IOSpool')!;
  document = attachProcedureTool(document, task.id, action.id, 0, io.id);
  document = editProcedureOperations(document, task.id, action.id, original.id, 'after\nnext');
  definition.documents[0] = document;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-procedure-links-')));
  const id = store.create({ name: 'links' }).id;
  store.saveApplication(id, 0, definition);
  const stored = store.application(id).definition.documents[0]!;
  expect(
    procedureAssociations(stored, task.id, action.id).map(({ entry }) => entry.attributes.IOID),
  ).toEqual(['0', 'S']);
  expect(procedureAssociations(stored, task.id, action.id)[0]!.entry.sourceId).toBe(
    original.sourceId,
  );
  const exported = exportNativeDefinitionsXml(stored);
  expect(exported).toContain('Custom="retained"');
  expect(exported).toContain('Value="yes"');
  expect(exported).toContain('Operations="after#EOL#next"');
  const reimported = importXml(exported).documents[0]!;
  const reTask = nativeDefinitionsOf(reimported).entries.find((entry) => entry.kind === 'Task')!;
  expect(
    procedureAssociations(
      reimported,
      reTask.id,
      protocolOf(reimported, reTask.id).rows[0]!.action.id,
    ).map(({ entry }) => entry.attributes.IOID),
  ).toEqual(['0', 'S']);
});
