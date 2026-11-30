import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { XmlNode } from '@xtea/model';
import { exportLegacyDocumentXml } from '@xtea/legacy-import';
import { parseXml } from '../../legacy-import/src/xml';
import reference from '../../../docs/inventory/driver-operational-outcomes-1113b-reference.json';
import {
  o09EditorWebCounterpart,
  o09NativeEditorDefinition,
} from '../../../tests/fixtures/o09-editor-native';
import { editO09Definition } from '../../../tests/fixtures/o09-editor-outcomes';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { readO09CapturedInput } from '../../../tests/fixtures/o09-captured-input';
import { ProjectStore } from './index';
function semantic(node: XmlNode): unknown {
  const children = node.children.map(semantic);
  if (node.name === 'System')
    children.sort((a, b) => {
      const key = (v: unknown) => {
        const n = v as { name: string; attributes: Record<string, string> };
        return n.name + ':' + (n.attributes.ID ?? '');
      };
      return key(a).localeCompare(key(b));
    });
  return {
    name: node.name,
    attributes: node.attributes,
    text: /^\s*$/.test(node.text) ? '' : node.text,
    children,
  };
}
const xml = (value: string) => semantic(parseXml(value));
test('W18 original operational baseline retains owned child runtime and constructor prefix boundaries', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(
    JSON.parse(readO09CapturedInput(reference, 'tests/fixtures/o09-editor-input.json')).cases,
  ).toHaveLength(12);
  for (const side of ['binary', 'pinned'] as const) {
    for (const item of reference[side].definitionBackups) {
      expect(item.editorVersion).toContain('not pinned Editor execution');
      expect(item.needBackupAfterFirstSave).toBe(false);
      expect(item.secondBackupNames).toEqual(item.backupFiles.map((file) => file.name));
      expect(xml(item.savedDomXml)).toEqual(xml(item.beforeXml));
      expect(xml(item.writtenXml)).toEqual(xml(item.editedXml));
      expect(xml(item.secondSaveXml)).toEqual(xml(item.editedXml));
      for (const prefix of [item.load, item.reload]) {
        expect(prefix.childStopped).toBe(true);
        expect(prefix.exitCode).toBe(0);
        expect(prefix.javaSha256).toMatch(/^[0-9a-f]{64}$/);
        const measured = JSON.parse(prefix.outputJson);
        expect(measured.loadError).toBe('java.awt.HeadlessException');
        expect(measured.activationCompleted).toBe(false);
        expect(measured.nativeSystemNodeCreated).toBe(true);
      }
      expect(xml(JSON.parse(item.reload.outputJson).parsedXml)).toEqual(xml(item.editedXml));
      expect(item.choiceStack).toContain('Editor.saveFileWithCurrentFileName');
      expect(item.backupFiles).toHaveLength(item.case === 'approve' ? 1 : 0);
      if (item.case === 'approve')
        expect(xml(item.backupFiles[0]!.xml)).toEqual(xml(item.beforeXml));
      expect(item.notifications).toBe(item.case === 'failed-destination' ? 1 : 0);
      if (item.notifications)
        expect(item.notificationStacks[0]).toContain('Editor.saveFileWithCurrentFileName');
    }
    for (const item of reference[side].crashRecovery) {
      expect(item.childStopped).toBe(true);
      expect(item.javaSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(item.exitCode).toBe(item.case === 'normal' ? 0 : 23);
      expect(item.recoveredRows).toEqual(item.case === 'no-prefix' ? [] : [{ ID: 'committed' }]);
      expect(item.afterFreshWrite).toEqual([
        { ID: 'after-crash' },
        ...(item.case === 'no-prefix' ? [] : [{ ID: 'committed' }]),
      ]);
    }
  }
  const stable = (side: typeof reference.binary) => ({
    backups: side.definitionBackups.map((item) => ({
      id: item.input,
      mode: item.case,
      old: xml(item.savedDomXml),
      written: xml(item.writtenXml),
      copies: item.backupFiles.map((file) => xml(file.xml)),
      notifications: item.notifications,
    })),
    recovery: side.crashRecovery.map((item) => ({
      case: item.case,
      rows: item.recoveredRows,
      usable: item.afterFreshWrite,
    })),
  });
  expect(stable(reference.binary)).toEqual(stable(reference.pinned));
});
for (const item of reference.binary.definitionBackups)
  test(`W18 actual definition backup projection ${item.input} ${item.case}`, () => {
    const definition = o09NativeEditorDefinition(item.imported),
      sourceTree = definition.documents[0]!.sourceTree,
      store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-backup-'))),
      id = store.create({ name: 'Native backup semantic counterpart' }).id;
    store.saveApplication(id, 0, definition);
    expect(xml(exportLegacyDocumentXml(store.application(id).definition.documents[0]!))).toEqual(
      semantic(o09EditorWebCounterpart(item.beforeXml, sourceTree)),
    );
    // Web archive is taken before the edit; it is NOT the native automatic one-time BackupFolder mechanism.
    const snapshot = item.case === 'approve' ? store.exportBackup(id) : undefined;
    const changed = editO09Definition(definition.documents[0]!, 'E05');
    store.saveApplication(id, 1, { ...definition, documents: [changed] });
    expect(xml(exportLegacyDocumentXml(store.application(id).definition.documents[0]!))).toEqual(
      semantic(o09EditorWebCounterpart(item.writtenXml, sourceTree)),
    );
    if (snapshot) {
      const target = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-backup-target-'))),
        preview = target.previewBackup(Buffer.from(JSON.stringify(snapshot))),
        restored = target.confirmRestore(preview.id);
      expect(
        xml(exportLegacyDocumentXml(target.application(restored.id).definition.documents[0]!)),
      ).toEqual(semantic(o09EditorWebCounterpart(item.backupFiles[0]!.xml, sourceTree)));
    }
    // Decline/failed Native folder cases compare saved-definition semantics only, not full backup failure/authority parity.
  });
